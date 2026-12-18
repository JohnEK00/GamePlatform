//! F046 `GET /api/mention-suggestions` (docs/API.md § F046 additions, spec § 0.10): username
//! prefix suggestions for the composers. Not people search: usernames only, people the caller
//! follows first, blocks filtered both ways, its own rate-limit bucket and no search gate.

use axum::Json;
use axum::extract::State;
use serde::{Deserialize, Serialize};
use sqlx::Row;

use crate::AppState;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::extract::ApiQuery;
use crate::mentions::{NAME_MAX, SUGGEST_FOLLOWED_SQL, SUGGEST_OTHERS_SQL, is_name_char};
use crate::models::{UserRef, user_ref_from_row};
use crate::ratelimit::Limit;
use crate::routes::games::limit_user;

/// Suggestions per response.
pub const SUGGEST_LIMIT: usize = 8;
/// Rows read from the "others" range (enough to fill 8 after removing followed users).
pub const SUGGEST_OTHERS_LIMIT: i64 = 16;

const BAD_Q: &str = "q must be 1-24 letters, digits or underscores";

#[derive(Debug, Deserialize, Default)]
pub struct SuggestQuery {
    pub q: Option<String>,
}

/// `MentionSuggestion`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MentionSuggestion {
    pub user: UserRef,
    /// The caller follows this user.
    pub following: bool,
}

/// `MentionSuggestions` (at most 8 items).
#[derive(Debug, Serialize)]
pub struct MentionSuggestions {
    pub items: Vec<MentionSuggestion>,
}

/// `q` without one optional leading `@`, lowercased: 1-24 of `[A-Za-z0-9_]`, else `None`.
pub fn parse_q(raw: Option<&str>) -> Option<String> {
    let raw = raw?;
    let q = raw.strip_prefix('@').unwrap_or(raw);
    let n = q.chars().count();
    if n == 0 || n > NAME_MAX || !q.chars().all(is_name_char) {
        return None;
    }
    Some(q.to_ascii_lowercase())
}

/// One suggestion row and its lowercased username.
struct SuggestRow {
    user: UserRef,
    lower: String,
}

async fn fetch(
    state: &AppState,
    sql: &str,
    caller: &str,
    lower: &str,
    limit: i64,
) -> AppResult<Vec<SuggestRow>> {
    let upper = format!("{lower}~");
    let rows = sqlx::query(sql)
        .bind(caller)
        .bind(lower)
        .bind(&upper)
        .bind(limit)
        .fetch_all(&state.db)
        .await?;
    rows.iter()
        .map(|r| {
            Ok(SuggestRow {
                user: user_ref_from_row(r, "u_")?,
                lower: r.try_get("username_lower")?,
            })
        })
        .collect::<Result<_, sqlx::Error>>()
        .map_err(AppError::from)
}

/// The merge (ARCHITECTURE § F046): an exact match from either list first, then the followed
/// rows, then the other rows not already listed, truncated to [`SUGGEST_LIMIT`].
fn merge(
    lower: &str,
    followed: Vec<SuggestRow>,
    others: Vec<SuggestRow>,
) -> Vec<MentionSuggestion> {
    let mut out: Vec<MentionSuggestion> = Vec::with_capacity(SUGGEST_LIMIT);
    let followed_ids: Vec<String> = followed.iter().map(|r| r.user.id.clone()).collect();
    let exact = followed
        .iter()
        .find(|r| r.lower == lower)
        .map(|r| (r.user.clone(), true))
        .or_else(|| {
            others
                .iter()
                .find(|r| r.lower == lower)
                .map(|r| (r.user.clone(), followed_ids.contains(&r.user.id)))
        });
    let exact_id = exact.as_ref().map(|(u, _)| u.id.clone());
    if let Some((user, following)) = exact {
        out.push(MentionSuggestion { user, following });
    }
    for r in followed {
        if Some(&r.user.id) != exact_id.as_ref() {
            out.push(MentionSuggestion {
                user: r.user,
                following: true,
            });
        }
    }
    for r in others {
        if Some(&r.user.id) != exact_id.as_ref() && !followed_ids.contains(&r.user.id) {
            out.push(MentionSuggestion {
                user: r.user,
                following: false,
            });
        }
    }
    out.truncate(SUGGEST_LIMIT);
    out
}

/// `GET /api/mention-suggestions?q=` (🔒): auth (401) → `Limit::MentionSuggest` (429) → `q`
/// (400) → the followed range (8) and the others range (16) → merge.
pub async fn suggest(
    State(state): State<AppState>,
    user: AuthUser,
    ApiQuery(query): ApiQuery<SuggestQuery>,
) -> AppResult<Json<MentionSuggestions>> {
    limit_user(&state, Limit::MentionSuggest, &user.id)?;
    let lower = parse_q(query.q.as_deref()).ok_or_else(|| AppError::BadRequest(BAD_Q.into()))?;
    let followed = fetch(
        &state,
        SUGGEST_FOLLOWED_SQL,
        &user.id,
        &lower,
        SUGGEST_LIMIT as i64,
    )
    .await?;
    let others = fetch(
        &state,
        SUGGEST_OTHERS_SQL,
        &user.id,
        &lower,
        SUGGEST_OTHERS_LIMIT,
    )
    .await?;
    Ok(Json(MentionSuggestions {
        items: merge(&lower, followed, others),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn q_rules() {
        assert_eq!(parse_q(Some("Mi")).as_deref(), Some("mi"));
        assert_eq!(parse_q(Some("@mi")).as_deref(), Some("mi"));
        assert_eq!(parse_q(Some("a_1")).as_deref(), Some("a_1"));
        assert_eq!(parse_q(Some(&"a".repeat(24))).map(|s| s.len()), Some(24));
        for bad in ["", "@", "@@mi", "mi-a", "mi a", "ü", "mi%", &"a".repeat(25)] {
            assert_eq!(parse_q(Some(bad)), None, "{bad:?}");
        }
        assert_eq!(parse_q(None), None);
    }

    fn row(id: &str, name: &str) -> SuggestRow {
        SuggestRow {
            user: UserRef {
                id: id.into(),
                username: name.into(),
                display_name: name.into(),
                avatar_url: None,
            },
            lower: name.to_ascii_lowercase(),
        }
    }

    #[test]
    fn merge_order() {
        let followed = vec![row("2", "mia_b"), row("3", "mia_c")];
        let others = vec![
            row("1", "mia"),
            row("2", "mia_b"),
            row("4", "mia_d"),
            row("3", "mia_c"),
        ];
        let got: Vec<(String, bool)> = merge("mia", followed, others)
            .into_iter()
            .map(|s| (s.user.username, s.following))
            .collect();
        assert_eq!(
            got,
            vec![
                ("mia".into(), false),
                ("mia_b".into(), true),
                ("mia_c".into(), true),
                ("mia_d".into(), false),
            ]
        );
        // An exact match the caller follows comes first, still `following`.
        let got = merge(
            "mia",
            vec![row("1", "mia"), row("2", "mia_b")],
            vec![row("1", "mia")],
        );
        assert_eq!(got[0].user.id, "1");
        assert!(got[0].following);
        assert_eq!(got.len(), 2);
        // Truncated to 8.
        let others: Vec<SuggestRow> = (0..16)
            .map(|i| row(&i.to_string(), &format!("m{i:02}")))
            .collect();
        assert_eq!(merge("m", vec![], others).len(), SUGGEST_LIMIT);
    }
}
