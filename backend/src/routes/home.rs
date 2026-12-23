//! F047 curated home picks (docs/API.md § F047 additions, docs/ARCHITECTURE.md § F051 + F047
//! additions, spec `docs/features/F051-screenshot-posts-and-home-picks.md` Part B):
//! `GET /api/home/featured` (public), `GET`/`PUT /api/admin/home-picks` (admin).
//!
//! Up to [`HOME_PICKS_MAX`] admin-chosen games in ordered places (`home_picks`). The home block
//! lists the picks whose game is published now, then fills the empty places from the
//! `sort=top` order. Unpublished picks stay saved (hidden); deleting a game deletes its pick.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use sqlx::sqlite::SqliteRow;

use crate::AppState;
use crate::auth::AdminUser;
use crate::error::{AppError, AppResult};
use crate::extract::ApiJson;
use crate::models::{GAME_SELECT, GameSummary, UserRef, game_row_from_row, user_ref_from_row};
use crate::notifications::{self as notif, Dedupe, Kind, NewNotification};
use crate::routes::users::validate_featured_ids;

/// Places on the home page (positions 0–3); equals `users::FEATURED_GAMES_MAX`.
pub const HOME_PICKS_MAX: usize = 4;
/// Top-rated ids read for the fill: enough to skip up to 3 listed picks and still fill 4.
pub const HOME_TOP_FILL: i64 = 8;

/// Every saved pick in place order, with the picking admin (NULL columns when deleted).
pub const HOME_PICKS_SQL: &str = "\
SELECT hp.game_id, hp.position, hp.picked_at,
       u.id AS p_id, u.username AS p_username, u.display_name AS p_display_name,
       u.avatar_ext AS p_avatar_ext, u.avatar_version AS p_avatar_version
FROM home_picks hp INDEXED BY idx_home_picks_position
LEFT JOIN users u ON u.id = hp.picked_by
ORDER BY hp.position";

/// `?1` limit ([`HOME_TOP_FILL`]): the `sort=top` order, ids only.
pub const HOME_TOP_IDS_SQL: &str = "\
SELECT id FROM games INDEXED BY idx_games_pub_top
WHERE published = 1
ORDER BY rating_score DESC, rating_count DESC, created_at DESC, id
LIMIT ?1";

/// `?1` JSON array of ids: `GameSummary` rows; the caller orders them by the id list.
pub fn games_by_ids_sql() -> String {
    format!("{GAME_SELECT} WHERE g.id IN (SELECT value FROM json_each(?1))")
}

/// `?1` JSON array of ids: the ids that are published games now.
pub const HOME_PICKS_PUBLISHED_SQL: &str = "\
SELECT j.value FROM json_each(?1) j
CROSS JOIN games g INDEXED BY sqlite_autoindex_games_1 ON g.id = j.value
WHERE g.published = 1";

pub const HOME_PICKS_CLEAR_SQL: &str = "DELETE FROM home_picks";

/// `?1` game id, `?2` position, `?3` picked_by or NULL, `?4` picked_at.
pub const HOME_PICKS_INSERT_SQL: &str = "\
INSERT INTO home_picks (game_id, position, picked_by, picked_at) VALUES (?1, ?2, ?3, ?4)";

/// F061 (`?1` JSON array of game ids: the added and removed ids), inside the PUT's
/// transaction: each existing game's owner, for the `homePicked` notification and its
/// withdrawal (ARCHITECTURE § F061 + F063 additions, verbatim).
pub const HOME_PICK_OWNERS_SQL: &str = "\
SELECT g.id, g.owner_id FROM json_each(?1) j
CROSS JOIN games g INDEXED BY sqlite_autoindex_games_1 ON g.id = j.value";

/// F061 (pure): the ids of `new` not in `saved` (in `new` order: "added") and the ids of
/// `saved` not in `new` (in `saved` order, which is position order: "removed").
pub fn pick_changes(saved: &[String], new: &[String]) -> (Vec<String>, Vec<String>) {
    let added = new
        .iter()
        .filter(|id| !saved.contains(id))
        .cloned()
        .collect();
    let removed = saved
        .iter()
        .filter(|id| !new.contains(id))
        .cloned()
        .collect();
    (added, removed)
}

/// `HomeFeaturedItem` (API § F047 "Types").
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeFeaturedItem {
    pub game: GameSummary,
    /// `"pick"` or `"topRated"`.
    pub source: &'static str,
}

/// `HomeFeatured`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeFeatured {
    pub items: Vec<HomeFeaturedItem>,
}

/// `HomePick`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomePick {
    pub game: GameSummary,
    pub position: i64,
    /// False while the game is unpublished.
    pub visible: bool,
    pub picked_at: String,
    pub picked_by: Option<UserRef>,
}

/// `AdminHomePicks`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminHomePicks {
    pub items: Vec<HomePick>,
}

/// `HomePicksRequest`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomePicksBody {
    pub game_ids: Vec<String>,
}

/// One saved row of [`HOME_PICKS_SQL`].
struct SavedPick {
    game_id: String,
    position: i64,
    picked_at: String,
    picked_by: Option<UserRef>,
}

fn saved_pick_from_row(row: &SqliteRow) -> Result<SavedPick, sqlx::Error> {
    let picker: Option<String> = row.try_get("p_id")?;
    Ok(SavedPick {
        game_id: row.try_get("game_id")?,
        position: row.try_get("position")?,
        picked_at: row.try_get("picked_at")?,
        picked_by: match picker {
            Some(_) => Some(user_ref_from_row(row, "p_")?),
            None => None,
        },
    })
}

fn ids_json(ids: &[String]) -> AppResult<String> {
    serde_json::to_string(ids).map_err(|e| AppError::Internal(format!("json: {e}")))
}

/// The `GameSummary` of each id that exists, by id.
async fn games_by_ids(state: &AppState, ids: &[String]) -> AppResult<HashMap<String, GameSummary>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query(&games_by_ids_sql())
        .bind(ids_json(ids)?)
        .fetch_all(&state.db)
        .await?;
    let mut out = HashMap::with_capacity(rows.len());
    for row in &rows {
        let summary = game_row_from_row(row)?.summary();
        out.insert(summary.id.clone(), summary);
    }
    Ok(out)
}

async fn saved_picks(state: &AppState) -> AppResult<Vec<SavedPick>> {
    let rows = sqlx::query(HOME_PICKS_SQL).fetch_all(&state.db).await?;
    Ok(rows
        .iter()
        .map(saved_pick_from_row)
        .collect::<Result<Vec<_>, _>>()?)
}

/// The home block from the picks' games (in position order, hidden ones included) and the
/// top-rated games (in the `sort=top` order): visible picks first (`pick`), then top-rated games
/// not already listed (`topRated`), at most `max` items.
pub fn merge_featured(
    picks: Vec<GameSummary>,
    top: Vec<GameSummary>,
    max: usize,
) -> Vec<HomeFeaturedItem> {
    let mut items: Vec<HomeFeaturedItem> = Vec::with_capacity(max);
    let mut listed: HashSet<String> = HashSet::new();
    let sources = picks
        .into_iter()
        .filter(|g| g.published)
        .map(|g| (g, "pick"))
        .chain(
            top.into_iter()
                .filter(|g| g.published)
                .map(|g| (g, "topRated")),
        );
    for (game, source) in sources {
        if items.len() >= max {
            break;
        }
        if listed.insert(game.id.clone()) {
            items.push(HomeFeaturedItem { game, source });
        }
    }
    items
}

/// `GET /api/home/featured`'s items (spec § 0.11): picks → their games → the visible ones in
/// position order → if fewer than 4, `HOME_TOP_IDS_SQL` (8) → the ids not listed → their
/// games in id-list order → [`merge_featured`].
pub async fn load_home_featured(state: &AppState) -> AppResult<Vec<HomeFeaturedItem>> {
    let saved = saved_picks(state).await?;
    let pick_ids: Vec<String> = saved.iter().map(|p| p.game_id.clone()).collect();
    let mut pick_games = games_by_ids(state, &pick_ids).await?;
    let picks: Vec<GameSummary> = pick_ids
        .iter()
        .filter_map(|id| pick_games.remove(id))
        .collect();
    let visible = picks.iter().filter(|g| g.published).count();
    let mut top = Vec::new();
    if visible < HOME_PICKS_MAX {
        let top_ids: Vec<String> = sqlx::query_scalar(HOME_TOP_IDS_SQL)
            .bind(HOME_TOP_FILL)
            .fetch_all(&state.db)
            .await?;
        let listed: HashSet<&str> = picks
            .iter()
            .filter(|g| g.published)
            .map(|g| g.id.as_str())
            .collect();
        let wanted: Vec<String> = top_ids
            .into_iter()
            .filter(|id| !listed.contains(id.as_str()))
            .take(HOME_PICKS_MAX - visible)
            .collect();
        let mut top_games = games_by_ids(state, &wanted).await?;
        top = wanted
            .iter()
            .filter_map(|id| top_games.remove(id))
            .collect();
    }
    Ok(merge_featured(picks, top, HOME_PICKS_MAX))
}

/// `GET /api/home/featured` (public, no rate limit, the same for every viewer).
pub async fn get_home_featured(State(state): State<AppState>) -> AppResult<Json<HomeFeatured>> {
    Ok(Json(HomeFeatured {
        items: load_home_featured(&state).await?,
    }))
}

/// Every saved pick in position order with its game; a pick whose game vanished between the two
/// reads is skipped.
async fn load_admin_picks(state: &AppState) -> AppResult<AdminHomePicks> {
    let saved = saved_picks(state).await?;
    let ids: Vec<String> = saved.iter().map(|p| p.game_id.clone()).collect();
    let mut games = games_by_ids(state, &ids).await?;
    let items = saved
        .into_iter()
        .filter_map(|p| {
            let game = games.remove(&p.game_id)?;
            Some(HomePick {
                visible: game.published,
                game,
                position: p.position,
                picked_at: p.picked_at,
                picked_by: p.picked_by,
            })
        })
        .collect();
    Ok(AdminHomePicks { items })
}

/// `GET /api/admin/home-picks` (admin): every saved pick, hidden ones included.
pub async fn admin_get_home_picks(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> AppResult<Json<AdminHomePicks>> {
    Ok(Json(load_admin_picks(&state).await?))
}

/// `PUT /api/admin/home-picks` (admin, spec § 0.12): `AdminUser` → `ApiJson` → the F029 count
/// and duplicate checks → one `BEGIN IMMEDIATE` transaction: the saved picks, the published
/// ids, the first id neither published nor saved → 422 (rollback), else delete all and insert
/// in order (kept ids keep `picked_at`/`picked_by`) → commit → the GET shape. F061: the same
/// transaction computes the added and removed ids and reads their owners
/// ([`HOME_PICK_OWNERS_SQL`]); after the commit the removed picks' notifications are withdrawn
/// and the added picks' owners notified. No 4xx path writes anything.
pub async fn admin_put_home_picks(
    State(state): State<AppState>,
    admin: AdminUser,
    ApiJson(body): ApiJson<HomePicksBody>,
) -> AppResult<Json<AdminHomePicks>> {
    let ids = body.game_ids;
    validate_featured_ids(&ids)?;
    let now = crate::models::now_rfc3339();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    let saved: Vec<SavedPick> = sqlx::query(HOME_PICKS_SQL)
        .fetch_all(&mut *tx)
        .await?
        .iter()
        .map(saved_pick_from_row)
        .collect::<Result<Vec<_>, _>>()?;
    let published: Vec<String> = if ids.is_empty() {
        Vec::new()
    } else {
        sqlx::query_scalar(HOME_PICKS_PUBLISHED_SQL)
            .bind(ids_json(&ids)?)
            .fetch_all(&mut *tx)
            .await?
    };
    let saved_by_id: HashMap<&str, &SavedPick> =
        saved.iter().map(|p| (p.game_id.as_str(), p)).collect();
    if let Some(i) = ids
        .iter()
        .position(|id| !published.contains(id) && !saved_by_id.contains_key(id.as_str()))
    {
        // Dropping `tx` rolls back; nothing was written yet anyway.
        return Err(AppError::validation(format!(
            "gameIds[{i}] is not a published game"
        )));
    }
    // F061: the transitions against the list this transaction read, and their games' owners
    // (a game deleted meanwhile has no row, so it neither notifies nor withdraws).
    let saved_ids: Vec<String> = saved.iter().map(|p| p.game_id.clone()).collect();
    let (added, removed) = pick_changes(&saved_ids, &ids);
    let owners: HashMap<String, String> = if added.is_empty() && removed.is_empty() {
        HashMap::new()
    } else {
        let changed: Vec<String> = added.iter().chain(&removed).cloned().collect();
        sqlx::query_as::<_, (String, String)>(HOME_PICK_OWNERS_SQL)
            .bind(ids_json(&changed)?)
            .fetch_all(&mut *tx)
            .await?
            .into_iter()
            .collect()
    };
    sqlx::query(HOME_PICKS_CLEAR_SQL).execute(&mut *tx).await?;
    for (position, id) in ids.iter().enumerate() {
        let (picked_by, picked_at) = match saved_by_id.get(id.as_str()) {
            Some(p) => (
                p.picked_by.as_ref().map(|u| u.id.clone()),
                p.picked_at.clone(),
            ),
            None => (Some(admin.id.clone()), now.clone()),
        };
        sqlx::query(HOME_PICKS_INSERT_SQL)
            .bind(id)
            .bind(position as i64)
            .bind(picked_by)
            .bind(picked_at)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    notify_pick_changes(&state, &admin.id, &added, &removed, &owners).await;
    Ok(Json(load_admin_picks(&state).await?))
}

/// F061 (after the PUT's commit; best effort, never fails the request): withdraw each removed
/// pick's unread `homePicked` notification, then notify the owner of each added pick unless the
/// owner is the picking admin. The event's actor is the owner (the platform-kind rule,
/// `notifications::Kind::HomePicked`): the admin is never stored. Group dedupe, the restore of
/// a withdrawn notification, the `homePicks` setting and game mutes are the write statements'
/// own rules.
async fn notify_pick_changes(
    state: &AppState,
    admin_id: &str,
    added: &[String],
    removed: &[String],
    owners: &HashMap<String, String>,
) {
    for id in removed {
        if let Some(owner) = owners.get(id) {
            notif::withdraw_pool(&state.db, owner, Kind::HomePicked, &notif::game_group(id)).await;
        }
    }
    for id in added {
        let Some(owner) = owners.get(id) else {
            continue;
        };
        if owner == admin_id {
            continue;
        }
        notif::notify_pool(
            &state.db,
            &NewNotification {
                recipient_id: owner.clone(),
                kind: Kind::HomePicked,
                group_key: notif::game_group(id),
                game_id: Some(id.clone()),
                comment_id: None,
                actor_id: owner.clone(),
                event_comment_id: None,
                event_screenshot_id: None,
                dedupe: Dedupe::Group,
                thread_id: None,
                collection_id: None,
                post_id: None,
                event_post_reply_id: None,
                now: chrono::Utc::now(),
            },
        )
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::users::FEATURED_GAMES_MAX;

    #[test]
    fn home_picks_max_matches_featured_max() {
        assert_eq!(HOME_PICKS_MAX, FEATURED_GAMES_MAX);
        assert!(HOME_TOP_FILL as usize >= 2 * HOME_PICKS_MAX);
    }

    #[test]
    fn f061_pick_changes() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        // Reorder: nothing.
        assert_eq!(
            pick_changes(&s(&["a", "b"]), &s(&["b", "a"])),
            (vec![], vec![])
        );
        // Added in request order, removed in saved order.
        assert_eq!(
            pick_changes(&s(&["a", "b", "c"]), &s(&["d", "b", "e"])),
            (s(&["d", "e"]), s(&["a", "c"]))
        );
        // Clear all.
        assert_eq!(pick_changes(&s(&["a", "b"]), &[]), (vec![], s(&["a", "b"])));
        assert_eq!(pick_changes(&[], &s(&["x"])), (s(&["x"]), vec![]));
    }

    fn game(id: &str, published: bool) -> GameSummary {
        GameSummary {
            id: id.into(),
            title: format!("Game {id}"),
            description: String::new(),
            tags: vec![],
            owner: UserRef {
                id: "u1".into(),
                username: "owner".into(),
                display_name: "Owner".into(),
                avatar_url: None,
            },
            thumbnail_url: None,
            plays: 0,
            rating_avg: 0.0,
            rating_count: 0,
            published,
            created_at: String::new(),
            updated_at: String::new(),
            favorites: 0,
            plays_week: 0,
            last_updated_at: None,
        }
    }

    fn view(items: &[HomeFeaturedItem]) -> Vec<(String, &'static str)> {
        items
            .iter()
            .map(|i| (i.game.id.clone(), i.source))
            .collect()
    }

    fn pairs(v: &[(&str, &'static str)]) -> Vec<(String, &'static str)> {
        v.iter().map(|(id, s)| (id.to_string(), *s)).collect()
    }

    #[test]
    fn merge_without_picks_is_the_top_list() {
        let top = ["t1", "t2", "t3", "t4", "t5"]
            .map(|id| game(id, true))
            .to_vec();
        let got = merge_featured(vec![], top, 4);
        assert_eq!(
            view(&got),
            pairs(&[
                ("t1", "topRated"),
                ("t2", "topRated"),
                ("t3", "topRated"),
                ("t4", "topRated")
            ])
        );
        assert!(merge_featured(vec![], vec![], 4).is_empty());
    }

    #[test]
    fn merge_two_picks_then_fill_skipping_a_listed_pick() {
        let picks = vec![game("p1", true), game("t1", true)];
        let top = ["t1", "t2", "t3", "t4"].map(|id| game(id, true)).to_vec();
        let got = merge_featured(picks, top, 4);
        assert_eq!(
            view(&got),
            pairs(&[
                ("p1", "pick"),
                ("t1", "pick"),
                ("t2", "topRated"),
                ("t3", "topRated")
            ])
        );
    }

    #[test]
    fn merge_four_picks_use_no_fill() {
        let picks = ["a", "b", "c", "d"].map(|id| game(id, true)).to_vec();
        let top = ["t1", "t2"].map(|id| game(id, true)).to_vec();
        let got = merge_featured(picks, top, 4);
        assert_eq!(
            view(&got),
            pairs(&[("a", "pick"), ("b", "pick"), ("c", "pick"), ("d", "pick")])
        );
    }

    #[test]
    fn merge_skips_a_hidden_pick() {
        let picks = vec![game("a", true), game("hidden", false), game("b", true)];
        let top = ["t1", "t2", "t3"].map(|id| game(id, true)).to_vec();
        let got = merge_featured(picks, top, 4);
        assert_eq!(
            view(&got),
            pairs(&[
                ("a", "pick"),
                ("b", "pick"),
                ("t1", "topRated"),
                ("t2", "topRated")
            ])
        );
    }
}
