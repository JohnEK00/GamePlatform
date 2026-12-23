//! F059 follow tags (spec `docs/features/F059-follow-tags.md` § 6, API § F059 additions,
//! ARCHITECTURE § F059 additions): the endpoints, the `tag_activity` writers, the feed's tag
//! source (sourcing, precedence, filters, kinds), paging exactness against a brute-force
//! reference, and the plan test. The ignored cost test is in `tests/f059/cost.rs`.

mod common;

#[path = "f059/cost.rs"]
mod cost;

#[path = "f040/cost.rs"]
mod f040_cost;

#[path = "f053/cost.rs"]
mod f053_cost;

#[path = "f054/cost.rs"]
mod f054_cost;

use axum::http::{Method, StatusCode};
use common::*;
use serde_json::{Value, json};
use sqlx::Row;
use webgame_server::activity::{
    KINDS, TAG_ACTIVITY_GAME_SQL, TAG_ACTIVITY_POST_CLEAR_SQL, TAG_ACTIVITY_POST_FILL_SQL,
};
use webgame_server::hashtags;
use webgame_server::routes::feed::{
    FEED_SQL, FOLLOWED_TAGS_OF_SQL, feed_game_kinds, feed_tag_arms, feed_tag_games_sql,
    feed_tags_sql,
};
use webgame_server::routes::tag_follows::{
    FOLLOWED_TAGS_LIST_SQL, FOLLOWED_TAGS_MAX, TAG_FOLLOW_INSERT_SQL,
};

const BAD_TAG: &str =
    "Tags you follow have 2-24 characters: a-z, 0-9, - and _, with at least one letter.";
const CAP: &str = "You can follow at most 50 tags";

/// The migration, for its backfill statements.
const MIGRATION: &str = include_str!("../migrations/0045_f059.sql");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_string()
}

async fn empty(t: &TestApp, method: Method, uri: &str, tok: Option<&str>) -> Resp {
    t.send(method, uri, tok, None, vec![], &[]).await
}

async fn ok_empty(t: &TestApp, method: Method, uri: &str, tok: &str) {
    let r = empty(t, method, uri, Some(tok)).await;
    assert!(r.status.is_success(), "{uri}: {} {}", r.status, r.text());
}

async fn get_ok(t: &TestApp, uri: &str, tok: Option<&str>) -> Value {
    let r = t.get(uri, tok).await;
    assert_eq!(r.status, StatusCode::OK, "{uri}: {}", r.text());
    r.json()
}

async fn count(t: &TestApp, sql: &str, binds: &[&str]) -> i64 {
    let mut q = sqlx::query_scalar::<_, i64>(sql);
    for b in binds {
        q = q.bind(*b);
    }
    q.fetch_one(&t.state.db).await.unwrap()
}

async fn exec(t: &TestApp, sql: &str, binds: &[&str]) {
    let mut q = sqlx::query(sql);
    for b in binds {
        q = q.bind(*b);
    }
    q.execute(&t.state.db).await.unwrap();
}

#[track_caller]
fn assert_error(r: &Resp, status: StatusCode, code: &str, message: &str) {
    assert_eq!(r.status, status, "{}", r.text());
    assert_eq!(r.error_code(), code, "{}", r.text());
    assert_eq!(r.json()["error"]["message"], message, "{}", r.text());
}

async fn follow_tag(t: &TestApp, tok: &str, raw: &str) -> Resp {
    empty(
        t,
        Method::PUT,
        &format!("/api/tags/{raw}/follow"),
        Some(tok),
    )
    .await
}

async fn unfollow_tag(t: &TestApp, tok: &str, raw: &str) -> Resp {
    empty(
        t,
        Method::DELETE,
        &format!("/api/tags/{raw}/follow"),
        Some(tok),
    )
    .await
}

async fn follow_ok(t: &TestApp, tok: &str, raw: &str) {
    let r = follow_tag(t, tok, raw).await;
    assert_eq!(r.status, StatusCode::OK, "{raw}: {}", r.text());
}

async fn post_id(t: &TestApp, tok: &str, body: &str) -> String {
    let r = t
        .json(
            Method::POST,
            "/api/posts",
            Some(tok),
            json!({ "body": body }),
        )
        .await;
    assert_eq!(r.status, StatusCode::CREATED, "{}", r.text());
    s(&r.json()["id"])
}

async fn edit_post(t: &TestApp, tok: &str, pid: &str, body: &str) {
    let base: Option<String> = sqlx::query_scalar("SELECT edited_at FROM posts WHERE id = ?")
        .bind(pid)
        .fetch_one(&t.state.db)
        .await
        .unwrap();
    let r = t
        .json(
            Method::PATCH,
            &format!("/api/posts/{pid}"),
            Some(tok),
            json!({ "body": body, "baseEditedAt": base }),
        )
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

async fn patch_game(t: &TestApp, tok: &str, gid: &str, body: Value) {
    let r = t
        .json(Method::PATCH, &format!("/api/games/{gid}"), Some(tok), body)
        .await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
}

/// `(activity_id, tag, kind, actor_id, game_id)` rows, by event then tag.
type TaRow = (i64, String, String, String, Option<String>);

async fn ta_rows(t: &TestApp) -> Vec<TaRow> {
    sqlx::query_as(
        "SELECT activity_id, tag, kind, actor_id, game_id FROM tag_activity \
         ORDER BY activity_id, tag",
    )
    .fetch_all(&t.state.db)
    .await
    .unwrap()
}

/// No `tag_activity` row outlives its event.
async fn assert_no_orphans(t: &TestApp) {
    assert_eq!(
        count(
            t,
            "SELECT COUNT(*) FROM tag_activity t LEFT JOIN activity_events e \
             ON e.id = t.activity_id WHERE e.id IS NULL",
            &[]
        )
        .await,
        0
    );
}

async fn event_of_post(t: &TestApp, pid: &str) -> i64 {
    count(
        t,
        "SELECT id FROM activity_events WHERE post_id = ? AND kind = 'postCreated'",
        &[pid],
    )
    .await
}

/// One feed item as `(id, kind, reason, tag, subject)`: subject is the post or game id.
type Item = (String, String, String, Option<String>, String);

fn feed_items(v: &Value) -> Vec<Item> {
    v["items"]
        .as_array()
        .unwrap_or_else(|| panic!("no items: {v}"))
        .iter()
        .map(|i| {
            let subject = if i["kind"] == "postCreated" {
                s(&i["post"]["id"])
            } else {
                s(&i["game"]["id"])
            };
            assert!(i.as_object().unwrap().contains_key("tag"), "{i}");
            (
                s(&i["id"]),
                s(&i["kind"]),
                s(&i["reason"]),
                i["tag"].as_str().map(str::to_string),
                subject,
            )
        })
        .collect()
}

async fn feed(t: &TestApp, tok: &str, query: &str) -> Vec<Item> {
    feed_items(&get_ok(t, &format!("/api/feed{query}"), Some(tok)).await)
}

/// The items of `subject`, as `(reason, tag)`.
fn about(items: &[Item], subject: &str) -> Vec<(String, Option<String>)> {
    items
        .iter()
        .filter(|i| i.4 == subject)
        .map(|i| (i.2.clone(), i.3.clone()))
        .collect()
}

fn pos(items: &[Item], subject: &str) -> usize {
    items
        .iter()
        .position(|i| i.4 == subject)
        .unwrap_or_else(|| panic!("{subject} not in the feed"))
}

fn tagged(tag: &str) -> Vec<(String, Option<String>)> {
    vec![("tag".to_string(), Some(tag.to_string()))]
}

fn reason(r: &str) -> Vec<(String, Option<String>)> {
    vec![(r.to_string(), None)]
}

/// The migration's two backfill statements (section 3), verbatim from the file.
fn backfill_statements() -> Vec<String> {
    let tail = MIGRATION
        .split("-- 3. Backfill from the existing events.")
        .nth(1)
        .unwrap();
    let out: Vec<String> = tail
        .split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    assert_eq!(out.len(), 2, "{out:?}");
    assert!(
        out.iter()
            .all(|s| s.starts_with("INSERT OR IGNORE INTO tag_activity"))
    );
    out
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

#[tokio::test]
async fn put_and_delete_are_idempotent_and_canonical() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    for raw in ["Puzzle", "puzzle", "%20puzzle%20", "PUZZLE"] {
        let r = follow_tag(&t, &mia, raw).await;
        assert_eq!(r.status, StatusCode::OK, "{raw}: {}", r.text());
        assert_eq!(
            r.json(),
            json!({ "tag": "puzzle", "following": true }),
            "{raw}"
        );
    }
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM followed_tags", &[]).await,
        1
    );
    let list = get_ok(&t, "/api/users/me/followed-tags", Some(&mia)).await;
    assert_eq!(list["max"], 50);
    assert_eq!(list["items"].as_array().unwrap().len(), 1);
    assert_eq!(list["items"][0]["tag"], "puzzle");
    let at = s(&list["items"][0]["followedAt"]);
    assert!(at.ends_with('Z') && at.len() == 24, "{at}");
    let mut keys: Vec<&String> = list["items"][0].as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(keys, ["followedAt", "tag"]);

    for raw in ["%20Puzzle", "puzzle", "puzzle"] {
        let r = unfollow_tag(&t, &mia, raw).await;
        assert_eq!(r.status, StatusCode::OK, "{raw}: {}", r.text());
        assert_eq!(
            r.json(),
            json!({ "tag": "puzzle", "following": false }),
            "{raw}"
        );
    }
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM followed_tags", &[]).await,
        0
    );
    // Unfollowing a tag never followed is fine too.
    let r = unfollow_tag(&t, &mia, "speedrun").await;
    assert_eq!(r.json(), json!({ "tag": "speedrun", "following": false }));
    assert_eq!(
        get_ok(&t, "/api/users/me/followed-tags", Some(&mia)).await,
        json!({ "items": [], "max": 50 })
    );
}

#[tokio::test]
async fn invalid_tags_are_422_on_put_and_delete() {
    let t = setup().await;
    let (mia, _) = t.register("mia").await;
    let long = "a".repeat(25);
    for raw in [
        "tower%20defense",
        "%23puzzle",
        "1",
        "x",
        long.as_str(),
        "caf%C3%A9",
        "puzzle-",
        "%20",
        "%20%20",
    ] {
        for method in [Method::PUT, Method::DELETE] {
            let r = empty(
                &t,
                method.clone(),
                &format!("/api/tags/{raw}/follow"),
                Some(&mia),
            )
            .await;
            assert_error(&r, StatusCode::UNPROCESSABLE_ENTITY, "validation", BAD_TAG);
        }
    }
    // A literally empty segment doesn't reach the handler (no route matches it).
    let r = empty(&t, Method::PUT, "/api/tags//follow", Some(&mia)).await;
    assert!(r.status.is_client_error(), "{}", r.status);
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM followed_tags", &[]).await,
        0
    );
    // 24 characters is fine.
    follow_ok(&t, &mia, &"a".repeat(24)).await;
}

#[tokio::test]
async fn auth_and_the_shared_rate_limit() {
    let t = setup_with(|c| c.rate_limit = true).await;
    let (mia, _) = t.register("mia").await;
    for (method, uri) in [
        (Method::PUT, "/api/tags/puzzle/follow"),
        (Method::DELETE, "/api/tags/puzzle/follow"),
        (Method::GET, "/api/users/me/followed-tags"),
        // 401 comes before the tag check.
        (Method::PUT, "/api/tags/x/follow"),
    ] {
        let r = empty(&t, method.clone(), uri, None).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{uri}");
        assert_eq!(r.error_code(), "unauthorized", "{uri}");
        let r = empty(&t, method, uri, Some("not-a-token")).await;
        assert_eq!(r.status, StatusCode::UNAUTHORIZED, "{uri}");
    }
    // 60 writes, PUT and DELETE alternating (one shared bucket), and invalid tags spend too.
    for k in 0..60 {
        let r = if k == 59 {
            follow_tag(&t, &mia, "x").await
        } else if k % 2 == 0 {
            follow_tag(&t, &mia, "puzzle").await
        } else {
            unfollow_tag(&t, &mia, "puzzle").await
        };
        assert_ne!(r.status, StatusCode::TOO_MANY_REQUESTS, "{k}");
    }
    for r in [
        follow_tag(&t, &mia, "puzzle").await,
        unfollow_tag(&t, &mia, "puzzle").await,
        // 429 comes before the tag check.
        follow_tag(&t, &mia, "x").await,
    ] {
        assert_eq!(r.status, StatusCode::TOO_MANY_REQUESTS, "{}", r.text());
        assert_eq!(r.error_code(), "rate_limited");
        assert!(!r.header("retry-after").is_empty());
    }
    // The list has no rate limit, and other buckets are untouched.
    for _ in 0..5 {
        get_ok(&t, "/api/users/me/followed-tags", Some(&mia)).await;
    }
    let (_, _) = t.register("bob").await;
    let r = empty(&t, Method::PUT, "/api/users/bob/follow", Some(&mia)).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.text());
    // The bucket refills: 60 per 10 minutes.
    t.clock.advance(std::time::Duration::from_secs(10));
    follow_ok(&t, &mia, "puzzle").await;
}

#[tokio::test]
async fn the_cap_is_50() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    for k in 0..50 {
        follow_ok(&t, &mia, &format!("tag{k:02}")).await;
    }
    let r = follow_tag(&t, &mia, "onemore").await;
    assert_error(&r, StatusCode::UNPROCESSABLE_ENTITY, "validation", CAP);
    // Already following at 50: 200, no write.
    let r = follow_tag(&t, &mia, "TAG07").await;
    assert_eq!(r.json(), json!({ "tag": "tag07", "following": true }));
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM followed_tags", &[]).await,
        50
    );
    // The guarded insert alone never goes over the cap.
    let n = sqlx::query(TAG_FOLLOW_INSERT_SQL)
        .bind(&mia_id)
        .bind("direct")
        .bind("2026-01-01T00:00:00.000Z")
        .bind(FOLLOWED_TAGS_MAX)
        .execute(&t.state.db)
        .await
        .unwrap()
        .rows_affected();
    assert_eq!(n, 0);
    // Unfollow one, and a new one fits again.
    ok_empty(&t, Method::DELETE, "/api/tags/tag00/follow", &mia).await;
    follow_ok(&t, &mia, "onemore").await;
    let r = follow_tag(&t, &mia, "twomore").await;
    assert_error(&r, StatusCode::UNPROCESSABLE_ENTITY, "validation", CAP);
    let list = get_ok(&t, "/api/users/me/followed-tags", Some(&mia)).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 50);
    assert_eq!(list["max"], 50);
}

#[tokio::test]
async fn the_list_is_private_newest_first_and_goes_with_the_user() {
    let t = setup().await;
    let (mia, mia_id) = t.register("mia").await;
    let (bob, _) = t.register("bob").await;
    for tag in ["zeta", "alpha", "mid", "beta"] {
        follow_ok(&t, &mia, tag).await;
    }
    follow_ok(&t, &bob, "bobonly").await;
    let stamps = [
        ("zeta", "2026-03-01T00:00:00.000Z"),
        ("alpha", "2026-03-02T00:00:00.000Z"),
        ("mid", "2026-03-02T00:00:00.000Z"),
        ("beta", "2026-02-01T00:00:00.000Z"),
    ];
    for (tag, at) in stamps {
        exec(
            &t,
            "UPDATE followed_tags SET created_at = ? WHERE user_id = ? AND tag = ?",
            &[at, &mia_id, tag],
        )
        .await;
    }
    let list = get_ok(&t, "/api/users/me/followed-tags", Some(&mia)).await;
    assert_eq!(
        list,
        json!({
            "items": [
                { "tag": "alpha", "followedAt": "2026-03-02T00:00:00.000Z" },
                { "tag": "mid", "followedAt": "2026-03-02T00:00:00.000Z" },
                { "tag": "zeta", "followedAt": "2026-03-01T00:00:00.000Z" },
                { "tag": "beta", "followedAt": "2026-02-01T00:00:00.000Z" }
            ],
            "max": 50
        })
    );
    let theirs = get_ok(&t, "/api/users/me/followed-tags", Some(&bob)).await;
    assert_eq!(theirs["items"].as_array().unwrap().len(), 1);
    assert_eq!(theirs["items"][0]["tag"], "bobonly");
    // Nothing public says who follows a tag.
    let profile = get_ok(&t, "/api/users/mia", Some(&bob)).await.to_string();
    assert!(!profile.contains("zeta"), "{profile}");
    // `me` isn't a username here.
    let r = t.get("/api/users/mia/followed-tags", Some(&bob)).await;
    assert!(r.status.is_client_error(), "{}", r.status);

    exec(&t, "DELETE FROM users WHERE id = ?", &[&mia_id]).await;
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM followed_tags WHERE user_id = ?",
            &[&mia_id]
        )
        .await,
        0
    );
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM followed_tags", &[]).await,
        1
    );
}

// ---------------------------------------------------------------------------
// Writers
// ---------------------------------------------------------------------------

#[tokio::test]
async fn post_writers_create_edit_delete_and_backfill() {
    let t = setup().await;
    let (sam, sam_id) = t.register("sam").await;
    let pid = post_id(&t, &sam, "#puzzle #Retro hello").await;
    let eid = event_of_post(&t, &pid).await;
    assert_eq!(
        ta_rows(&t).await,
        [
            (
                eid,
                "puzzle".into(),
                "postCreated".into(),
                sam_id.clone(),
                None
            ),
            (
                eid,
                "retro".into(),
                "postCreated".into(),
                sam_id.clone(),
                None
            ),
        ]
    );
    assert_no_orphans(&t).await;

    // A post without tags writes none.
    let plain = post_id(&t, &sam, "no tags here").await;
    assert_eq!(ta_rows(&t).await.len(), 2);

    // Edit: exactly the new tags, same event.
    edit_post(&t, &sam, &pid, "#retro #arcade edited").await;
    assert_eq!(
        ta_rows(&t).await,
        [
            (
                eid,
                "arcade".into(),
                "postCreated".into(),
                sam_id.clone(),
                None
            ),
            (
                eid,
                "retro".into(),
                "postCreated".into(),
                sam_id.clone(),
                None
            ),
        ]
    );
    assert_eq!(event_of_post(&t, &pid).await, eid);
    // An edit that adds tags to a plain post.
    edit_post(&t, &sam, &plain, "now #speedrun").await;
    let peid = event_of_post(&t, &plain).await;
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM tag_activity WHERE activity_id = ? AND tag = 'speedrun'",
            &[&peid.to_string()]
        )
        .await,
        1
    );
    // An edit removing every tag.
    edit_post(&t, &sam, &plain, "plain again").await;
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM tag_activity WHERE activity_id = ?",
            &[&peid.to_string()]
        )
        .await,
        0
    );
    assert_no_orphans(&t).await;

    // The migration's backfill writes exactly what the writers wrote.
    let before = ta_rows(&t).await;
    exec(&t, "DELETE FROM tag_activity", &[]).await;
    for sql in backfill_statements() {
        exec(&t, &sql, &[]).await;
    }
    assert_eq!(ta_rows(&t).await, before);

    // Deleting the post removes its rows.
    ok_empty(&t, Method::DELETE, &format!("/api/posts/{pid}"), &sam).await;
    assert!(ta_rows(&t).await.is_empty());
    assert_no_orphans(&t).await;

    // The F054 backfill batch: a raw post (with its event) without `post_tags` gets both.
    let body = "#Puzzle and #rpg from before";
    exec(
        &t,
        "INSERT INTO posts (id, author_id, body, created_at) \
         VALUES ('raw1', ?, ?, '2026-10-01T00:00:00.000Z')",
        &[&sam_id, body],
    )
    .await;
    exec(
        &t,
        "INSERT INTO activity_events (actor_id, kind, post_id, day, created_at) \
         VALUES (?, 'postCreated', 'raw1', '2026-10-01', '2026-10-01T00:00:00.000Z')",
        &[&sam_id],
    )
    .await;
    let raw_eid = event_of_post(&t, "raw1").await;
    let tagged = hashtags::tag_batch(&t.state, &[("raw1".to_string(), body.to_string())])
        .await
        .unwrap();
    assert_eq!(tagged, 1);
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM post_tags WHERE post_id = 'raw1'",
            &[]
        )
        .await,
        2
    );
    assert_eq!(
        ta_rows(&t).await,
        [
            (
                raw_eid,
                "puzzle".into(),
                "postCreated".into(),
                sam_id.clone(),
                None
            ),
            (
                raw_eid,
                "rpg".into(),
                "postCreated".into(),
                sam_id.clone(),
                None
            ),
        ]
    );
    // A second batch over the same post writes nothing new.
    let tagged = hashtags::tag_batch(&t.state, &[("raw1".to_string(), body.to_string())])
        .await
        .unwrap();
    assert_eq!(tagged, 0);
    assert_eq!(ta_rows(&t).await.len(), 2);
    assert_no_orphans(&t).await;

    // Deleting the user removes everything (cascade through the event).
    exec(&t, "DELETE FROM users WHERE id = ?", &[&sam_id]).await;
    assert!(ta_rows(&t).await.is_empty());
}

#[tokio::test]
async fn game_writers_first_publish_only() {
    let t = setup().await;
    let (cat, cat_id) = t.register("cat").await;
    // Created published.
    let g1 = s(&t
        .create_game(&cat, "One", "puzzle,tower defense", true)
        .await["id"]);
    let e1 = count(
        &t,
        "SELECT id FROM activity_events WHERE game_id = ? AND kind = 'gamePublished'",
        &[&g1],
    )
    .await;
    assert_eq!(
        ta_rows(&t).await,
        [
            (
                e1,
                "puzzle".into(),
                "gamePublished".into(),
                cat_id.clone(),
                Some(g1.clone())
            ),
            (
                e1,
                "tower defense".into(),
                "gamePublished".into(),
                cat_id.clone(),
                Some(g1.clone())
            ),
        ]
    );
    // Created unpublished: nothing, until the first publish by PATCH.
    let g2 = s(&t
        .create_game(&cat, "Two", "puzzle,tower defense", false)
        .await["id"]);
    assert_eq!(ta_rows(&t).await.len(), 2);
    patch_game(&t, &cat, &g2, json!({ "published": true })).await;
    let e2 = count(
        &t,
        "SELECT id FROM activity_events WHERE game_id = ? AND kind = 'gamePublished'",
        &[&g2],
    )
    .await;
    let rows = ta_rows(&t).await;
    assert_eq!(rows.len(), 4);
    assert_eq!(
        rows[2..],
        [
            (
                e2,
                "puzzle".into(),
                "gamePublished".into(),
                cat_id.clone(),
                Some(g2.clone())
            ),
            (
                e2,
                "tower defense".into(),
                "gamePublished".into(),
                cat_id.clone(),
                Some(g2.clone())
            ),
        ]
    );
    assert_no_orphans(&t).await;
    // Re-publishing writes nothing, and nor do later tag edits.
    patch_game(&t, &cat, &g2, json!({ "published": false })).await;
    patch_game(
        &t,
        &cat,
        &g2,
        json!({ "published": true, "tags": ["arcade"] }),
    )
    .await;
    assert_eq!(ta_rows(&t).await, rows);
    assert_eq!(
        count(
            &t,
            "SELECT COUNT(*) FROM activity_events WHERE kind = 'gamePublished'",
            &[]
        )
        .await,
        2
    );
    // Deleting the game removes its rows.
    ok_empty(&t, Method::DELETE, &format!("/api/games/{g1}"), &cat).await;
    assert_eq!(ta_rows(&t).await, rows[2..].to_vec());
    assert_no_orphans(&t).await;
}

// ---------------------------------------------------------------------------
// Feed sourcing
// ---------------------------------------------------------------------------

#[tokio::test]
async fn feed_sources_rules_and_precedence() {
    let t = setup().await;
    let (vee, vee_id) = t.register("vee").await;
    let (fay, _) = t.register("fay").await; // followed by vee
    let (sam, _) = t.register("sam").await; // a stranger
    let (bob, _) = t.register("bob").await; // vee blocks bob
    let (ned, _) = t.register("ned").await; // ned blocks vee
    ok_empty(&t, Method::PUT, "/api/users/fay/follow", &vee).await;
    follow_ok(&t, &vee, "puzzle").await;
    follow_ok(&t, &vee, "Retro").await;

    // Created first, edited later to add #retro (it must keep its place).
    let late = post_id(&t, &sam, "#arcade only for now").await;
    let p_puzzle = post_id(&t, &sam, "#puzzle one").await;
    let p_both = post_id(&t, &sam, "#retro #Puzzle two").await;
    let p_fay = post_id(&t, &fay, "#puzzle from fay").await;
    let p_own = post_id(&t, &vee, "#puzzle my own").await;
    let p_bob = post_id(&t, &bob, "#puzzle by bob").await;
    let p_ned = post_id(&t, &ned, "#puzzle by ned").await;
    let p_other = post_id(&t, &sam, "#chess not followed").await;
    let g_tag = s(&t.create_game(&sam, "Tagged", "puzzle", true).await["id"]);
    let g_fav = s(&t.create_game(&sam, "Fav", "puzzle,arcade", true).await["id"]);
    let g_removed = s(&t.create_game(&sam, "Removed", "retro,chess", true).await["id"]);
    let g_added = s(&t.create_game(&sam, "Added", "chess", true).await["id"]);
    let g_untagged = s(&t.create_game(&sam, "Plain", "chess", true).await["id"]);
    ok_empty(
        &t,
        Method::PUT,
        &format!("/api/games/{g_fav}/favorite"),
        &vee,
    )
    .await;
    ok_empty(&t, Method::PUT, "/api/users/bob/block", &vee).await;
    ok_empty(&t, Method::PUT, "/api/users/vee/block", &ned).await;
    patch_game(&t, &sam, &g_removed, json!({ "tags": ["chess"] })).await;
    patch_game(&t, &sam, &g_added, json!({ "tags": ["chess", "puzzle"] })).await;
    edit_post(&t, &sam, &late, "#arcade and now #retro").await;

    let all = feed(&t, &vee, "").await;
    assert_eq!(about(&all, &p_puzzle), tagged("puzzle"));
    assert_eq!(
        about(&all, &p_both),
        tagged("puzzle"),
        "byte order, listed once"
    );
    assert_eq!(about(&all, &p_fay), reason("following"));
    assert_eq!(about(&all, &g_tag), tagged("puzzle"));
    assert_eq!(about(&all, &g_fav), reason("favorite"));
    assert_eq!(about(&all, &late), tagged("retro"));
    for absent in [
        &p_own,
        &p_bob,
        &p_ned,
        &p_other,
        &g_removed,
        &g_added,
        &g_untagged,
    ] {
        assert!(about(&all, absent).is_empty(), "{absent}");
    }
    // The edited post keeps its place: below everything created after it.
    let late_at = pos(&all, &late);
    assert_eq!(late_at, all.len() - 1, "{all:?}");
    assert!(pos(&all, &p_puzzle) < late_at);
    // Newest first, by event id.
    // F063: ids are opaque; the server key gives the event ids back.
    let ids: Vec<i64> = all.iter().map(|i| feed_event_id(&t, &i.0)).collect();
    let mut sorted = ids.clone();
    sorted.sort_by(|a, b| b.cmp(a));
    assert_eq!(ids, sorted);
    // Every other item has a null tag.
    assert!(all.iter().all(|i| (i.2 == "tag") == i.3.is_some()));

    // Unpublished: absent; republished: present again (no new event).
    patch_game(&t, &sam, &g_tag, json!({ "published": false })).await;
    assert!(about(&feed(&t, &vee, "").await, &g_tag).is_empty());
    patch_game(&t, &sam, &g_tag, json!({ "published": true })).await;
    assert_eq!(about(&feed(&t, &vee, "").await, &g_tag), tagged("puzzle"));
    // Its tag removed: absent.
    patch_game(&t, &sam, &g_tag, json!({ "tags": ["arcade"] })).await;
    assert!(about(&feed(&t, &vee, "").await, &g_tag).is_empty());

    // kinds.
    let posts = feed(&t, &vee, "?kinds=postCreated").await;
    assert!(posts.iter().all(|i| i.1 == "postCreated"));
    assert_eq!(about(&posts, &p_puzzle), tagged("puzzle"));
    assert!(about(&posts, &g_fav).is_empty());
    let games = feed(&t, &vee, "?kinds=gamePublished,gameUpdated").await;
    assert!(games.iter().all(|i| i.1 == "gamePublished"));
    assert_eq!(about(&games, &g_fav), reason("favorite"));
    assert!(about(&games, &p_puzzle).is_empty());
    // A game tag item through the games tab.
    let g_new = s(&t.create_game(&sam, "New", "retro", true).await["id"]);
    let games = feed(&t, &vee, "?kinds=gamePublished,gameUpdated").await;
    assert_eq!(about(&games, &g_new), tagged("retro"));
    for kinds in [
        "collectionUpdated",
        "screenshotPosted",
        "gameUpdated,personalBest",
    ] {
        assert!(
            feed(&t, &vee, &format!("?kinds={kinds}")).await.is_empty(),
            "{kinds}"
        );
    }
    // Those kinds never run the tag statement: it would fail with the table renamed.
    exec(
        &t,
        "ALTER TABLE tag_activity RENAME TO tag_activity_off",
        &[],
    )
    .await;
    for kinds in [
        "collectionUpdated",
        "screenshotPosted",
        "gameUpdated,achievementUnlocked",
    ] {
        let r = t.get(&format!("/api/feed?kinds={kinds}"), Some(&vee)).await;
        assert_eq!(r.status, StatusCode::OK, "{kinds}: {}", r.text());
    }
    let r = t.get("/api/feed?kinds=postCreated", Some(&vee)).await;
    assert_eq!(r.status, StatusCode::INTERNAL_SERVER_ERROR);
    exec(
        &t,
        "ALTER TABLE tag_activity_off RENAME TO tag_activity",
        &[],
    )
    .await;
    // Unknown kinds are still 400; there's no `tags` kind.
    let r = t.get("/api/feed?kinds=tags", Some(&vee)).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);

    // Following the author: the post shows once, as following.
    ok_empty(&t, Method::PUT, "/api/users/sam/follow", &vee).await;
    let all = feed(&t, &vee, "").await;
    assert_eq!(about(&all, &p_puzzle), reason("following"));
    assert_eq!(about(&all, &g_new), reason("following"));
    ok_empty(&t, Method::DELETE, "/api/users/sam/follow", &vee).await;
    // Blocking the author: gone from tag sourcing; unblocking brings it back.
    ok_empty(&t, Method::PUT, "/api/users/sam/block", &vee).await;
    let all = feed(&t, &vee, "").await;
    assert!(about(&all, &p_puzzle).is_empty());
    assert!(about(&all, &g_fav).is_empty());
    ok_empty(&t, Method::DELETE, "/api/users/sam/block", &vee).await;
    assert_eq!(
        about(&feed(&t, &vee, "").await, &p_puzzle),
        tagged("puzzle")
    );
    // Unfollowing the tag removes its items.
    ok_empty(&t, Method::DELETE, "/api/tags/puzzle/follow", &vee).await;
    let all = feed(&t, &vee, "").await;
    assert!(about(&all, &p_puzzle).is_empty());
    assert_eq!(about(&all, &p_both), tagged("retro"));
    assert_eq!(about(&all, &p_fay), reason("following"));

    // A viewer following no tags gets exactly FEED_SQL's rows.
    ok_empty(&t, Method::DELETE, "/api/tags/retro/follow", &vee).await;
    let all = feed(&t, &vee, "?limit=50").await;
    let kinds = serde_json::to_string(&KINDS[..]).unwrap();
    let gk = serde_json::to_string(&feed_game_kinds(&KINDS)).unwrap();
    let direct: Vec<i64> = sqlx::query_scalar(&format!("SELECT id FROM ({FEED_SQL})"))
        .bind(&vee_id)
        .bind(None::<i64>)
        .bind(51)
        .bind(&kinds)
        .bind(&gk)
        .fetch_all(&t.state.db)
        .await
        .unwrap();
    // F063: ids are opaque; the server key gives the event ids back.
    let got: Vec<i64> = all.iter().map(|i| feed_event_id(&t, &i.0)).collect();
    assert_eq!(got, direct);
    assert!(all.iter().all(|i| i.2 != "tag" && i.3.is_none()));
}

// ---------------------------------------------------------------------------
// Paging exactness
// ---------------------------------------------------------------------------

const POOL: [&str; 7] = [
    "arcade", "puzzle", "retro", "rpg", "speedrun", "chess", "racing",
];
const FOLLOWED: [&str; 5] = ["arcade", "puzzle", "retro", "rpg", "speedrun"];

struct Lcg(u64);

impl Lcg {
    fn next(&mut self, n: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (self.0 >> 33) % n
    }
}

fn stamp(n: usize) -> String {
    format!(
        "2026-09-01T{:02}:{:02}:{:02}.000Z",
        n / 3600,
        (n / 60) % 60,
        n % 60
    )
}

/// 20 users, the viewer `vee` (follows 3 users and 5 tags, blocks one user, is blocked by
/// another, favorites 3 games), 40 games (one in 7 unpublished at the end, some owned by vee,
/// some with a tag removed or a followed tag added after the first publish) and 300 events:
/// about half posts with 0-3 #tags, then first publishes and updates. `f059_first_tags` holds
/// each game's tags at its first publish (the reference's source, independent of
/// `tag_activity`).
async fn paging_fixture(t: &TestApp, vee_id: &str) {
    let mut rng = Lcg(59);
    let users: Vec<String> = (0..20).map(|i| format!("pu{i:02}")).collect();
    for u in &users {
        exec(
            t,
            "INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
               display_name, bio, created_at) \
             VALUES (?1, ?1, ?1, ?1, ?1, 'h', ?1, '', '2026-01-01T00:00:00.000Z')",
            &[u],
        )
        .await;
    }
    for u in &users[..3] {
        exec(
            t,
            "INSERT INTO follows (follower_id, followee_id, created_at) \
             VALUES (?, ?, '2026-01-01T00:00:00.000Z')",
            &[vee_id, u],
        )
        .await;
    }
    exec(
        t,
        "INSERT INTO user_blocks (blocker_id, blocked_id, created_at) VALUES \
           (?1, 'pu03', '2026-01-01T00:00:00.000Z'), ('pu04', ?1, '2026-01-01T00:00:00.000Z')",
        &[vee_id],
    )
    .await;
    for tag in FOLLOWED {
        exec(
            t,
            "INSERT INTO followed_tags (user_id, tag, created_at) \
             VALUES (?, ?, '2026-01-01T00:00:00.000Z')",
            &[vee_id, tag],
        )
        .await;
    }
    exec(
        t,
        "CREATE TABLE f059_first_tags (game_id TEXT NOT NULL, tag TEXT NOT NULL)",
        &[],
    )
    .await;
    let mut games: Vec<(String, String, Vec<&str>)> = Vec::new();
    for i in 0..40 {
        let id = format!("pg{i:02}");
        let owner = if i % 13 == 5 {
            vee_id.to_string()
        } else {
            users[(i * 7) % 20].clone()
        };
        let mut tags: Vec<&str> = Vec::new();
        for _ in 0..=rng.next(3) {
            let tag = POOL[rng.next(7) as usize];
            if !tags.contains(&tag) {
                tags.push(tag);
            }
        }
        exec(
            t,
            "INSERT INTO games (id, owner_id, title, description, entry, width, height, \
               created_at, updated_at, first_published_at, published, actions_json, \
               controls_hint) \
             VALUES (?1, ?2, ?1, '', 'main.js', 800, 600, '2026-01-01T00:00:00.000Z', \
               '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 1, '[]', '')",
            &[&id, &owner],
        )
        .await;
        for (k, tag) in tags.iter().enumerate() {
            exec(
                t,
                "INSERT INTO game_tags (game_id, tag, position) VALUES (?, ?, ?)",
                &[&id, tag, &k.to_string()],
            )
            .await;
            exec(
                t,
                "INSERT INTO f059_first_tags (game_id, tag) VALUES (?, ?)",
                &[&id, tag],
            )
            .await;
        }
        games.push((id, owner, tags));
    }
    for g in ["pg01", "pg02", "pg09", "pg05"] {
        exec(
            t,
            "INSERT INTO favorites (user_id, game_id, created_at) \
             VALUES (?, ?, '2026-01-01T00:00:00.000Z')",
            &[vee_id, g],
        )
        .await;
    }
    let mut next_game = 0;
    for n in 0..300 {
        let at = stamp(n);
        let day = &at[..10];
        let roll = rng.next(4);
        if roll < 2 {
            let actor = if rng.next(21) == 20 {
                vee_id.to_string()
            } else {
                users[rng.next(20) as usize].clone()
            };
            let mut body = format!("post {n}");
            for _ in 0..rng.next(4) {
                body.push_str(&format!(" #{}", POOL[rng.next(7) as usize]));
            }
            let pid = format!("pp{n:03}");
            exec(
                t,
                "INSERT INTO posts (id, author_id, body, created_at) VALUES (?, ?, ?, ?)",
                &[&pid, &actor, &body, &at],
            )
            .await;
            let tags = hashtags::parse(&body);
            if !tags.is_empty() {
                exec(
                    t,
                    hashtags::POST_TAGS_INSERT_SQL,
                    &[&pid, &serde_json::to_string(&tags).unwrap()],
                )
                .await;
            }
            exec(
                t,
                "INSERT INTO activity_events (actor_id, kind, post_id, day, created_at) \
                 VALUES (?, 'postCreated', ?, ?, ?)",
                &[&actor, &pid, day, &at],
            )
            .await;
        } else {
            let (kind, g) = if roll == 2 && next_game < games.len() {
                next_game += 1;
                ("gamePublished", &games[next_game - 1])
            } else {
                ("gameUpdated", &games[rng.next(games.len() as u64) as usize])
            };
            exec(
                t,
                "INSERT INTO activity_events (actor_id, kind, game_id, version, day, created_at) \
                 VALUES (?, ?, ?, 1, ?, ?)",
                &[&g.1, kind, &g.0, day, &at],
            )
            .await;
        }
    }
    // tag_activity as the migration's backfill writes it (the games carry their first tags).
    for sql in backfill_statements() {
        exec(t, &sql, &[]).await;
    }
    // Then: tags removed and followed tags added after publishing, and unpublished games.
    for (i, (id, _, tags)) in games.iter().enumerate() {
        if i % 5 == 2 {
            exec(
                t,
                "DELETE FROM game_tags WHERE game_id = ? AND tag = ?",
                &[id, tags[0]],
            )
            .await;
        }
        if i % 6 == 1 {
            exec(
                t,
                "INSERT OR IGNORE INTO game_tags (game_id, tag, position) VALUES (?, 'puzzle', 9)",
                &[id],
            )
            .await;
        }
        if i % 7 == 3 {
            exec(t, "UPDATE games SET published = 0 WHERE id = ?", &[id]).await;
        }
    }
}

/// The reference feed by brute force over the tables: the F002 sources (followed actors'
/// game events of published games and posts; favorited games' publish/update events unless
/// the viewer blocked the actor) and the F059 source (§ 0.1, with the first-publish tags from
/// `f059_first_tags`), newest event first, as `(id, reason, tag)`.
async fn reference(
    t: &TestApp,
    vee_id: &str,
    kinds: &[&str],
) -> Vec<(String, String, Option<String>)> {
    let rows: Vec<(i64, String, Option<String>)> = sqlx::query_as(
        "WITH ev AS ( \
           SELECT e.id, \
             (e.actor_id IN (SELECT followee_id FROM follows WHERE follower_id = ?1) \
               AND (e.kind = 'postCreated' OR EXISTS (SELECT 1 FROM games g \
                    WHERE g.id = e.game_id AND g.published = 1))) AS by_follow, \
             (e.kind IN ('gamePublished', 'gameUpdated') \
               AND EXISTS (SELECT 1 FROM favorites f WHERE f.user_id = ?1 AND f.game_id = e.game_id) \
               AND EXISTS (SELECT 1 FROM games g WHERE g.id = e.game_id AND g.published = 1) \
               AND NOT EXISTS (SELECT 1 FROM user_blocks b \
                               WHERE b.blocker_id = ?1 AND b.blocked_id = e.actor_id)) AS by_fav, \
             CASE \
               WHEN EXISTS (SELECT 1 FROM user_blocks b \
                            WHERE (b.blocker_id = ?1 AND b.blocked_id = e.actor_id) \
                               OR (b.blocker_id = e.actor_id AND b.blocked_id = ?1)) THEN NULL \
               WHEN e.kind = 'postCreated' THEN \
                 (SELECT MIN(pt.tag) FROM post_tags pt JOIN followed_tags ft \
                    ON ft.user_id = ?1 AND ft.tag = pt.tag WHERE pt.post_id = e.post_id) \
               WHEN e.kind = 'gamePublished' AND EXISTS (SELECT 1 FROM games g \
                    WHERE g.id = e.game_id AND g.published = 1) THEN \
                 (SELECT MIN(f0.tag) FROM f059_first_tags f0 \
                    JOIN game_tags gt ON gt.game_id = f0.game_id AND gt.tag = f0.tag \
                    JOIN followed_tags ft ON ft.user_id = ?1 AND ft.tag = f0.tag \
                  WHERE f0.game_id = e.game_id) \
             END AS by_tag \
           FROM activity_events e \
           WHERE e.actor_id <> ?1 AND e.kind IN (SELECT value FROM json_each(?2)) \
         ) \
         SELECT id, CASE WHEN by_follow THEN 'following' WHEN by_fav THEN 'favorite' \
                         ELSE 'tag' END, \
                CASE WHEN by_follow OR by_fav THEN NULL ELSE by_tag END \
         FROM ev WHERE by_follow OR by_fav OR by_tag IS NOT NULL ORDER BY id DESC",
    )
    .bind(vee_id)
    .bind(serde_json::to_string(kinds).unwrap())
    .fetch_all(&t.state.db)
    .await
    .unwrap();
    // F063: the feed sends the server's token of each event id.
    rows.into_iter()
        .map(|(id, r, tag)| (feed_token(t, id), r, tag))
        .collect()
}

async fn page_all(
    t: &TestApp,
    tok: &str,
    kinds: Option<&str>,
    limit: usize,
) -> Vec<(String, String, Option<String>)> {
    let mut out = Vec::new();
    let mut cursor: Option<String> = None;
    let mut pages = 0;
    loop {
        let mut q = format!("/api/feed?limit={limit}");
        if let Some(k) = kinds {
            q.push_str(&format!("&kinds={k}"));
        }
        if let Some(c) = &cursor {
            q.push_str(&format!("&cursor={c}"));
        }
        let v = get_ok(t, &q, Some(tok)).await;
        let items = feed_items(&v);
        assert!(items.len() <= limit);
        out.extend(items.into_iter().map(|i| (i.0, i.2, i.3)));
        pages += 1;
        assert!(pages < 200, "paging doesn't end");
        match v["nextCursor"].as_str() {
            Some(c) => cursor = Some(c.to_string()),
            None => break,
        }
    }
    out
}

#[tokio::test]
async fn paging_is_exact_against_a_brute_force_reference() {
    let t = setup().await;
    let (vee, vee_id) = t.register("vee").await;
    paging_fixture(&t, &vee_id).await;
    assert_eq!(
        count(&t, "SELECT COUNT(*) FROM activity_events", &[]).await,
        300
    );
    for (kinds, list) in [
        (None, KINDS.to_vec()),
        (Some("postCreated"), vec!["postCreated"]),
        (
            Some("gamePublished,gameUpdated"),
            vec!["gamePublished", "gameUpdated"],
        ),
        (Some("gamePublished"), vec!["gamePublished"]),
        (Some("collectionUpdated"), vec!["collectionUpdated"]),
        (Some("screenshotPosted"), vec!["screenshotPosted"]),
    ] {
        let want = reference(&t, &vee_id, &list).await;
        if list == ["gamePublished", "gameUpdated"] || list == ["gamePublished"] {
            // Review 20 M1: the game-only tag statement is exercised.
            let n = want.iter().filter(|w| w.1 == "tag").count();
            assert!(n >= 2, "{kinds:?}: {n} tag items");
        }
        if kinds.is_none() {
            // The fixture covers every source, overlaps and filters.
            for r in ["following", "favorite", "tag"] {
                let n = want.iter().filter(|w| w.1 == r).count();
                assert!(n >= 5, "{r}: {n}");
            }
            assert!(want.len() >= 80, "{}", want.len());
            for tag in FOLLOWED {
                assert!(want.iter().any(|w| w.2.as_deref() == Some(tag)), "{tag}");
            }
        }
        let got = page_all(&t, &vee, kinds, 7).await;
        assert_eq!(got, want, "{kinds:?} limit 7");
        let ids: std::collections::HashSet<&String> = got.iter().map(|g| &g.0).collect();
        assert_eq!(ids.len(), got.len(), "duplicates");
        assert_eq!(
            page_all(&t, &vee, kinds, 50).await,
            want,
            "{kinds:?} limit 50"
        );
    }
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

async fn exec_db(db: &sqlx::SqlitePool, sql: &str) {
    sqlx::query(sql).execute(db).await.unwrap();
}

/// About the f049 plan-test scale (2,000 users, 5,000 games with 4 tags, 25,500 posts with
/// events, the viewer following 500 users and blocking 100), plus `post_tags` (two tags on
/// two posts in five: `puzzle` on every tenth post, the rest over `pt0`–`pt199`), the
/// backfilled `tag_activity` and the viewer's 50 followed tags.
async fn populate_plans(db: &sqlx::SqlitePool) {
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1999) \
         INSERT INTO users (id, username, username_lower, email, email_lower, password_hash, \
           display_name, bio, created_at) \
         SELECT printf('u%06d', i), printf('user%d', i), printf('user%d', i), printf('e%d', i), \
                printf('e%d', i), 'h', printf('Player %d', i), '', '2026-01-01T00:00:00.000Z' \
         FROM n",
    )
    .await;
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 4999) \
         INSERT INTO games (id, owner_id, title, description, entry, width, height, created_at, \
           updated_at, first_published_at, published, plays, actions_json, controls_hint) \
         SELECT 'g' || i, printf('u%06d', i % 2000), 'Game ' || i, '', 'main.js', 800, 600, \
                '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', \
                '2026-01-01T00:00:00.000Z', CASE WHEN i % 10 = 0 THEN 0 ELSE 1 END, i % 97, \
                '[]', '' FROM n",
    )
    .await;
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 4999), \
           k(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM k WHERE j < 3) \
         INSERT OR IGNORE INTO game_tags (game_id, tag, position) \
         SELECT 'g' || i, CASE WHEN j = 0 AND i % 7 = 0 THEN 'puzzle' \
                               ELSE 'pt' || ((i * 13 + j * 31) % 200) END, j \
         FROM n CROSS JOIN k",
    )
    .await;
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 25499) \
         INSERT INTO posts (id, author_id, body, created_at) \
         SELECT 'p' || i, printf('u%06d', i % 2000), 'hello', \
                strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', '+' || i || ' seconds') FROM n",
    )
    .await;
    let i = "CAST(substr(id, 2) AS INTEGER)";
    exec_db(
        db,
        &format!(
            "INSERT OR IGNORE INTO post_tags (post_id, tag, created_at) \
             SELECT id, CASE WHEN {i} % 10 = 0 THEN 'puzzle' ELSE 'pt' || (({i} * 7) % 200) END, \
                    created_at FROM posts WHERE {i} % 5 < 2 \
             UNION ALL \
             SELECT id, 'pt' || (({i} * 13 + 97) % 200), created_at FROM posts WHERE {i} % 5 < 2"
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
           SELECT owner_id, 'gamePublished', id, 1, NULL, \
                  strftime('%Y-%m-%dT%H:%M:%fZ', '2026-04-01', \
                    '+' || (CAST(substr(id, 2) AS INTEGER) * 5) || ' seconds') \
           FROM games WHERE published = 1) \
         ORDER BY at",
    )
    .await;
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500) \
         INSERT INTO follows (follower_id, followee_id, created_at) \
         SELECT 'u000000', printf('u%06d', i), '2026-01-01T00:00:00.000Z' FROM n",
    )
    .await;
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 9999) \
         INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) \
         SELECT CASE WHEN i < 100 THEN 'u000000' ELSE printf('u%06d', 1 + i % 1999) END, \
                printf('u%06d', CASE WHEN i < 100 THEN 1000 + i ELSE (i * 7919 + 17) % 2000 END), \
                '2026-02-02T00:00:00.000Z' FROM n \
         WHERE (CASE WHEN i < 100 THEN 'u000000' ELSE printf('u%06d', 1 + i % 1999) END) \
            <> printf('u%06d', CASE WHEN i < 100 THEN 1000 + i ELSE (i * 7919 + 17) % 2000 END)",
    )
    .await;
    for sql in backfill_statements() {
        exec_db(db, &sql).await;
    }
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 48) \
         INSERT INTO followed_tags (user_id, tag, created_at) \
         SELECT 'u000000', 'pt' || (i * 3), '2026-03-01T00:00:00.000Z' FROM n \
         UNION ALL SELECT 'u000000', 'puzzle', '2026-03-01T00:00:00.000Z'",
    )
    .await;
    // Other users' follows, for realistic statistics.
    exec_db(
        db,
        "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 4999) \
         INSERT OR IGNORE INTO followed_tags (user_id, tag, created_at) \
         SELECT printf('u%06d', 1 + i % 1999), 'pt' || ((i * 7) % 200), \
                '2026-03-01T00:00:00.000Z' FROM n",
    )
    .await;
}

#[track_caller]
fn no_scan(plan: &[String], aliases: &[&str], label: &str) {
    for d in plan {
        for a in aliases {
            assert!(
                !(d.starts_with(&format!("SCAN {a} ")) || d == &format!("SCAN {a}")),
                "{label}: SCAN {a}: {plan:#?}"
            );
        }
    }
}

#[track_caller]
fn contains(plan: &[String], want: &str, label: &str) {
    assert!(
        plan.iter().any(|d| d == want),
        "{label}: no `{want}`: {plan:#?}"
    );
}

fn temp_btrees(plan: &[String]) -> usize {
    plan.iter().filter(|d| d.contains("TEMP B-TREE")).count()
}

#[tokio::test]
async fn f059_query_plans_with_statistics() {
    let t = setup().await;
    let db = &t.state.db;
    let mut stale = stats_conn(&t).await;
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tag_activity")
        .fetch_one(&mut stale)
        .await
        .unwrap();
    populate_plans(db).await;
    assert!(count(&t, "SELECT COUNT(*) FROM tag_activity", &[]).await > 20_000);
    analyze_full(db).await;
    let mut fresh = stats_conn(&t).await;
    let stat1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_stat1")
        .fetch_one(&mut fresh)
        .await
        .unwrap();
    assert!(stat1 > 0);

    let viewer = "u000000";
    let tags: Vec<String> = sqlx::query_scalar(FOLLOWED_TAGS_OF_SQL)
        .bind(viewer)
        .fetch_all(db)
        .await
        .unwrap();
    assert_eq!(tags.len(), 50);
    assert_eq!(feed_tag_arms(tags.len()), 50);
    let deep: i64 = count(
        &t,
        "SELECT activity_id FROM tag_activity WHERE tag = 'puzzle' \
         ORDER BY activity_id DESC LIMIT 1 OFFSET 2000",
        &[],
    )
    .await;
    let kinds = r#"["gamePublished","postCreated"]"#;
    // Review 20 M1: the game-only statement (the Games tab) seeks the partial index, binds no
    // kinds list and otherwise has the same plan.
    type SqlOf = fn(usize) -> String;
    let variants: [(&str, SqlOf, &str); 2] = [
        (
            "feed_tags_sql",
            feed_tags_sql,
            "SEARCH t USING COVERING INDEX idx_tag_activity_tag_id (tag=? AND activity_id<?)",
        ),
        (
            "feed_tag_games_sql",
            feed_tag_games_sql,
            "SEARCH t USING COVERING INDEX idx_tag_activity_game (tag=? AND activity_id<?)",
        ),
    ];
    let runs: Vec<_> = variants
        .into_iter()
        .flat_map(|(name, sql_of, seek)| [1usize, 50].map(|arms| (name, sql_of, seek, arms)))
        .collect();
    for (when, conn) in [("after", &mut fresh), ("before", &mut stale)] {
        let mut btrees = Vec::new();
        for &(name, sql_of, seek, arms) in &runs {
            let sql = sql_of(arms);
            for cursor in [B::Null, B::I(deep)] {
                let label = format!("{when}: {name}({arms}), cursor {cursor:?}");
                let mut binds = vec![B::S(viewer), cursor, B::I(51)];
                if name == "feed_tags_sql" {
                    binds.push(B::S(kinds));
                }
                for k in 0..arms {
                    binds.push(B::S(tags.get(k).map_or("", String::as_str)));
                }
                let plan = plan_of(conn, &sql, &binds).await;
                let arm_seeks = plan.iter().filter(|d| *d == seek).count();
                assert_eq!(arm_seeks, arms, "{label}: {plan:#?}");
                for (alias, want) in [
                    (
                        "b1",
                        "SEARCH b1 USING COVERING INDEX sqlite_autoindex_user_blocks_1 \
                         (blocker_id=? AND blocked_id=?)",
                    ),
                    (
                        "b2",
                        "SEARCH b2 USING COVERING INDEX sqlite_autoindex_user_blocks_1 \
                         (blocker_id=? AND blocked_id=?)",
                    ),
                    (
                        "gt",
                        "SEARCH gt USING COVERING INDEX sqlite_autoindex_game_tags_1 \
                         (game_id=? AND tag=?)",
                    ),
                    ("g", "SEARCH g USING INDEX sqlite_autoindex_games_1 (id=?)"),
                    ("e", "SEARCH e USING INTEGER PRIMARY KEY (rowid=?)"),
                    ("u", "SEARCH u USING INDEX sqlite_autoindex_users_1 (id=?)"),
                    // Feed cost round: `via_tag`, per picked row.
                    (
                        "v",
                        "SEARCH v USING INDEX sqlite_autoindex_tag_activity_1 (activity_id=?)",
                    ),
                    (
                        "vt",
                        "SEARCH vt USING COVERING INDEX sqlite_autoindex_game_tags_1 \
                         (game_id=? AND tag=?)",
                    ),
                    // Feed cost round: the arms are merged in id order, never sorted.
                    ("merge", "MERGE (UNION)"),
                ] {
                    let n = plan.iter().filter(|d| *d == want).count();
                    let per_arm = ["b1", "b2", "gt", "g"].contains(&alias);
                    let want_n = match alias {
                        _ if per_arm => arms,
                        "merge" => arms - 1,
                        _ => 1,
                    };
                    assert_eq!(n, want_n, "{label}: {alias}: {plan:#?}");
                }
                no_scan(
                    &plan,
                    &["t", "e", "g", "gt", "b1", "b2", "u", "a", "v", "vt"],
                    &label,
                );
                let n = temp_btrees(&plan);
                assert!(n <= 2, "{label}: {n} TEMP B-TREE: {plan:#?}");
                btrees.push((name, n));
                // The statement runs and keeps every rule.
                let rows = bind_all(sqlx::query(&sql), &binds)
                    .fetch_all(&mut *conn)
                    .await
                    .unwrap();
                if name == "feed_tags_sql" || arms == 50 {
                    assert_eq!(rows.len(), 51, "{label}");
                } else {
                    // `puzzle` has fewer than 51 game rows below the deep cursor.
                    assert!(!rows.is_empty(), "{label}");
                }
                if name == "feed_tag_games_sql" {
                    // The same rows as the general statement asked for games only.
                    let mut general = binds.clone();
                    general.insert(3, B::S(r#"["gamePublished"]"#));
                    let want = bind_all(sqlx::query(&feed_tags_sql(arms)), &general)
                        .fetch_all(&mut *conn)
                        .await
                        .unwrap();
                    let key = |r: &sqlx::sqlite::SqliteRow| {
                        (
                            r.get::<i64, _>("id"),
                            r.get::<String, _>("kind"),
                            r.get::<Option<String>, _>("via_tag"),
                        )
                    };
                    assert_eq!(
                        rows.iter().map(key).collect::<Vec<_>>(),
                        want.iter().map(key).collect::<Vec<_>>(),
                        "{label}"
                    );
                    assert!(want.iter().all(|r| key(r).1 == "gamePublished"), "{label}");
                }
            }
        }
        // The same number of temp B-trees for every arm count and cursor of a statement.
        assert!(
            btrees.windows(2).all(|w| w[0].0 != w[1].0 || w[0] == w[1]),
            "{when}: {btrees:?}"
        );

        let plan = plan_of(conn, FOLLOWED_TAGS_OF_SQL, &[B::S(viewer)]).await;
        assert_eq!(
            plan,
            [
                "SEARCH followed_tags USING COVERING INDEX sqlite_autoindex_followed_tags_1 \
              (user_id=?)"
            ],
            "{when}"
        );
        let plan = plan_of(conn, FOLLOWED_TAGS_LIST_SQL, &[B::S(viewer)]).await;
        contains(
            &plan,
            "SEARCH followed_tags USING INDEX sqlite_autoindex_followed_tags_1 (user_id=?)",
            when,
        );
        assert!(
            plan.iter()
                .all(|d| !d.contains("TEMP B-TREE") || d == "USE TEMP B-TREE FOR ORDER BY"),
            "{when}: {plan:#?}"
        );
        let plan = plan_of(
            conn,
            TAG_FOLLOW_INSERT_SQL,
            &[
                B::S(viewer),
                B::S("newtag"),
                B::S("2026-01-01T00:00:00.000Z"),
                B::I(50),
            ],
        )
        .await;
        contains(
            &plan,
            "SEARCH followed_tags USING COVERING INDEX sqlite_autoindex_followed_tags_1 \
             (user_id=?)",
            when,
        );
        no_scan(&plan, &["followed_tags"], when);
        let plan = plan_of(conn, TAG_ACTIVITY_POST_CLEAR_SQL, &[B::S("p30")]).await;
        contains(
            &plan,
            "SEARCH activity_events USING INDEX idx_activity_post (post_id=?)",
            when,
        );
        contains(
            &plan,
            "SEARCH tag_activity USING COVERING INDEX sqlite_autoindex_tag_activity_1 \
             (activity_id=?)",
            when,
        );
        no_scan(&plan, &["tag_activity", "activity_events"], when);
        let plan = plan_of(conn, TAG_ACTIVITY_POST_FILL_SQL, &[B::S("p30")]).await;
        contains(
            &plan,
            "SEARCH e USING INDEX idx_activity_post (post_id=?)",
            when,
        );
        contains(
            &plan,
            "SEARCH pt USING COVERING INDEX sqlite_autoindex_post_tags_1 (post_id=?)",
            when,
        );
        no_scan(&plan, &["e", "pt"], when);
        let plan = plan_of(
            conn,
            TAG_ACTIVITY_GAME_SQL,
            &[B::I(1), B::S("u000001"), B::S("g1")],
        )
        .await;
        contains(
            &plan,
            "SEARCH gt USING COVERING INDEX sqlite_autoindex_game_tags_1 (game_id=?)",
            when,
        );
        no_scan(&plan, &["gt"], when);
    }
}
