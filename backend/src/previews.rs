//! F041: link previews (Open Graph and Twitter cards) for the web app's `index.html`.
//!
//! When the server hosts the web app (`WEB_DIST`), five client routes get a page-specific
//! `<title>`, description, canonical URL and card tags in place of the static defaults:
//! `/games/{id}`, `/u/{username}[/{section}]`, `/p/{id}`, `/c/{id}` and `/tags/{tag}`. The block
//! replaces the template's `<!-- pf:meta -->` … `<!-- /pf:meta -->` region.
//!
//! Privacy: only what a signed-out visitor sees is ever rendered, and the response never
//! depends on the viewer (cookies and `Authorization` are not read). Every path that isn't
//! previewed (no match, an unknown, unpublished or private target, no markers) gets exactly the
//! old `ServeFile(index.html)` response, so a hidden target is indistinguishable from an
//! unknown one.
//!
//! Absolute URLs use `PUBLIC_ORIGIN` only, never `Host` / `X-Forwarded-*`: a forged `Host` must
//! not end up in a page a shared cache may keep. Without it, the block has no URLs or images.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use sqlx::{Row, SqlitePool};
use tower::ServiceExt;
use tower_http::services::ServeFile;

use crate::AppState;
use crate::error::AppResult;
use crate::models::{avatar_url, banner_url, thumbnail_url};
use crate::routes::games::TAG_LEN_MAX;
use crate::screenshots::post_image_url;

pub const SITE_NAME: &str = "Pixelforge Arcade";
pub const SITE_DESCRIPTION: &str = "Pixelforge Arcade — play and share tiny WebGL games.";
pub const META_START: &str = "<!-- pf:meta -->";
pub const META_END: &str = "<!-- /pf:meta -->";
pub const PREVIEW_TTL: Duration = Duration::from_secs(60);
pub const PREVIEW_CACHE_MAX: usize = 2000;
pub const TITLE_MAX: usize = 100;
pub const DESCRIPTION_MAX: usize = 200;

/// Display names are at most 50 characters; cleaning them never cuts.
const NAME_MAX: usize = 200;
/// `/u/{username}/{section}` sections that are previewed (lowercase).
const SECTIONS: [&str; 4] = ["posts", "games", "screenshots", "collections"];
/// Ids of games, posts and collections in a matched path.
const ID_MAX: usize = 64;

// ---------------------------------------------------------------------------
// Statements (verbatim from ARCHITECTURE § F041 additions)
// ---------------------------------------------------------------------------

/// ?1 = game id; also loads a post's attached game.
pub const GAME_PREVIEW_SQL: &str = "\
SELECT g.id, g.title, g.description, g.thumbnail_ext, g.thumbnail_version,
       u.username, u.display_name
FROM games g INDEXED BY sqlite_autoindex_games_1
CROSS JOIN users u ON u.id = g.owner_id
WHERE g.id = ?1 AND +g.published = 1";

/// ?1 = lowercased username.
pub const PROFILE_PREVIEW_SQL: &str = "\
SELECT u.id, u.username, u.display_name, u.bio, u.avatar_ext, u.avatar_version,
       u.banner_ext, u.banner_version
FROM users u INDEXED BY sqlite_autoindex_users_2
WHERE u.username_lower = ?1";

/// ?1 = post id.
pub const POST_PREVIEW_SQL: &str = "\
SELECT p.body, p.game_id, p.collection_id,
       u.id AS a_id, u.username, u.display_name, u.avatar_ext, u.avatar_version
FROM posts p INDEXED BY sqlite_autoindex_posts_1
CROSS JOIN users u ON u.id = p.author_id
WHERE p.id = ?1";

/// F038 (ARCHITECTURE § F038 additions): ?1 = post id; the post's images in order (at most 4).
pub const POST_IMAGES_PREVIEW_SQL: &str = "\
SELECT pi.id, pi.ext, pi.alt
FROM post_images pi INDEXED BY idx_post_images_post_pos
WHERE pi.post_id = ?1
ORDER BY pi.position";

/// ?1 = collection id; also loads a post's attached collection.
pub const COLLECTION_PREVIEW_SQL: &str = "\
SELECT c.id, c.title, c.description, u.username, u.display_name
FROM collections c INDEXED BY sqlite_autoindex_collections_1
CROSS JOIN users u ON u.id = c.owner_id
WHERE c.id = ?1 AND +c.visibility = 'public'";

/// ?1 = collection id: the anonymous viewer's `coverUrls[0]`.
pub const COLLECTION_COVER_SQL: &str = "\
SELECT g.id, g.title, g.thumbnail_ext, g.thumbnail_version
FROM collection_games cg INDEXED BY idx_collection_games_order
CROSS JOIN games g ON g.id = cg.game_id
WHERE cg.collection_id = ?1 AND +g.published = 1 AND g.thumbnail_ext IS NOT NULL
ORDER BY cg.position, cg.added_at, cg.game_id
LIMIT 1";

/// ?1 = normalised tag.
pub const TAG_IMAGE_SQL: &str = "\
SELECT g.id, g.title, g.thumbnail_ext, g.thumbnail_version
FROM game_tags t INDEXED BY idx_game_tags_tag_game
CROSS JOIN games g ON g.id = t.game_id
WHERE t.tag = ?1 AND +g.published = 1 AND g.thumbnail_ext IS NOT NULL
ORDER BY g.created_at DESC, g.id
LIMIT 1";

// ---------------------------------------------------------------------------
// Route matching
// ---------------------------------------------------------------------------

/// A previewable page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PreviewTarget {
    Game(String),
    Profile {
        username_lower: String,
        section: Option<&'static str>,
    },
    Post(String),
    Collection(String),
    Tag(String),
}

impl PreviewTarget {
    /// The [`PreviewCache`] key.
    pub fn cache_key(&self) -> String {
        match self {
            Self::Game(id) => format!("g:{id}"),
            Self::Profile {
                username_lower,
                section,
            } => format!("u:{username_lower}:{}", section.unwrap_or("")),
            Self::Post(id) => format!("p:{id}"),
            Self::Collection(id) => format!("c:{id}"),
            Self::Tag(tag) => format!("t:{tag}"),
        }
    }
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Strict percent-decoding of one path segment: a bad escape or invalid UTF-8 is `None`.
fn decode_segment(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let h = b.get(i + 1..i + 3)?;
            out.push((hex_val(h[0])? << 4) | hex_val(h[1])?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn valid_id(s: &str) -> bool {
    (1..=ID_MAX).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

fn valid_username(s: &str) -> bool {
    (3..=24).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

/// Spec § 0.2: the raw request path (no query) → the previewed target, if any.
pub fn match_route(path: &str) -> Option<PreviewTarget> {
    let rest = path.strip_prefix('/')?;
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let raw: Vec<&str> = rest.split('/').collect();
    if !(2..=3).contains(&raw.len()) {
        return None;
    }
    let segs = raw
        .iter()
        .map(|s| decode_segment(s))
        .collect::<Option<Vec<String>>>()?;
    let lit = |s: &str| segs[0].eq_ignore_ascii_case(s);
    let id = || valid_id(&segs[1]).then(|| segs[1].clone());
    match segs.len() {
        2 if lit("games") => id().map(PreviewTarget::Game),
        2 if lit("p") => id().map(PreviewTarget::Post),
        2 if lit("c") => id().map(PreviewTarget::Collection),
        2 if lit("tags") => {
            let tag = segs[1].trim().to_lowercase();
            (1..=TAG_LEN_MAX)
                .contains(&tag.chars().count())
                .then_some(PreviewTarget::Tag(tag))
        }
        2 | 3 if lit("u") => {
            if !valid_username(&segs[1]) {
                return None;
            }
            let section = match segs.get(2) {
                None => None,
                Some(s) => Some(*SECTIONS.iter().find(|n| s.eq_ignore_ascii_case(n))?),
            };
            Some(PreviewTarget::Profile {
                username_lower: segs[1].to_ascii_lowercase(),
                section,
            })
        }
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/// Controls, line separators, and bidi / invisible formatting characters (spec § 0.5 step 1).
fn is_stripped(c: char) -> bool {
    matches!(
        c,
        '\u{0}'..='\u{1F}'
            | '\u{7F}'..='\u{9F}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{061C}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2069}'
            | '\u{FEFF}'
    )
}

/// Spec § 0.5: strip controls and bidi characters, collapse whitespace, trim, and cut to at
/// most `max` code points (ending with `…` when cut).
pub fn clean(s: &str, max: usize) -> String {
    let mut out = String::with_capacity(s.len());
    let mut space = false;
    for c in s.chars() {
        if is_stripped(c) || c.is_whitespace() {
            space = !out.is_empty();
            continue;
        }
        if space {
            out.push(' ');
            space = false;
        }
        out.push(c);
    }
    if out.chars().count() <= max {
        return out;
    }
    if max == 0 {
        return String::new();
    }
    let mut cut: String = out.chars().take(max - 1).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    cut
}

/// Spec § 0.6: HTML-escape `& < > " '` (for attribute values and `<title>` text).
pub fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

/// JavaScript's `encodeURIComponent`: every UTF-8 byte outside `A-Z a-z 0-9 - _ . ! ~ * ' ( )`
/// becomes `%XX` (uppercase hex).
pub fn encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `1234567` → `1,234,567`.
fn thousands(n: i64) -> String {
    let digits = n.unsigned_abs().to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3 + 1);
    if n < 0 {
        out.push('-');
    }
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

// ---------------------------------------------------------------------------
// The block
// ---------------------------------------------------------------------------

/// What one page previews. Texts are cleaned ([`clean`]) but not escaped; [`render_block`]
/// escapes every value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreviewMeta {
    pub title: String,
    pub description: String,
    pub og_type: &'static str,
    /// The site-relative canonical path (`/games/{id}`, …).
    pub path: String,
    /// `(site-relative image path, alt text, large card)`.
    pub image: Option<(String, String, bool)>,
}

/// Spec § 0.4: the tags that replace the marker region, one per line, each indented by four
/// spaces and ended with `\n`. URLs and images only with an `origin`.
pub fn render_block(meta: &PreviewMeta, origin: Option<&str>) -> String {
    let t = escape(&meta.title);
    let d = escape(&meta.description);
    let url = origin.map(|o| escape(&format!("{o}{}", meta.path)));
    let image = match (origin, &meta.image) {
        (Some(o), Some((path, alt, large))) => {
            Some((escape(&format!("{o}{path}")), escape(alt), *large))
        }
        _ => None,
    };
    let mut lines = Vec::with_capacity(15);
    lines.push(format!("<title>{t} · {SITE_NAME}</title>"));
    lines.push(format!(r#"<meta name="description" content="{d}" />"#));
    if let Some(u) = &url {
        lines.push(format!(r#"<link rel="canonical" href="{u}" />"#));
    }
    lines.push(format!(
        r#"<meta property="og:site_name" content="{SITE_NAME}" />"#
    ));
    lines.push(format!(
        r#"<meta property="og:type" content="{}" />"#,
        escape(meta.og_type)
    ));
    lines.push(format!(r#"<meta property="og:title" content="{t}" />"#));
    lines.push(format!(
        r#"<meta property="og:description" content="{d}" />"#
    ));
    if let Some(u) = &url {
        lines.push(format!(r#"<meta property="og:url" content="{u}" />"#));
    }
    if let Some((src, alt, _)) = &image {
        lines.push(format!(r#"<meta property="og:image" content="{src}" />"#));
        lines.push(format!(
            r#"<meta property="og:image:alt" content="{alt}" />"#
        ));
    }
    let card = match image {
        Some((_, _, true)) => "summary_large_image",
        _ => "summary",
    };
    lines.push(format!(r#"<meta name="twitter:card" content="{card}" />"#));
    lines.push(format!(r#"<meta name="twitter:title" content="{t}" />"#));
    lines.push(format!(
        r#"<meta name="twitter:description" content="{d}" />"#
    ));
    if let Some((src, alt, _)) = &image {
        lines.push(format!(r#"<meta name="twitter:image" content="{src}" />"#));
        lines.push(format!(
            r#"<meta name="twitter:image:alt" content="{alt}" />"#
        ));
    }
    lines.iter().map(|l| format!("    {l}\n")).collect()
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/// `N`: the display name, or the username when it is blank.
fn person(display_name: &str, username: &str) -> String {
    let n = clean(display_name, NAME_MAX);
    if n.is_empty() {
        username.to_string()
    } else {
        n
    }
}

struct GameRow {
    id: String,
    /// Cleaned (`T`).
    title: String,
    description: String,
    thumbnail: Option<String>,
    owner: String,
}

async fn load_game(db: &SqlitePool, id: &str) -> sqlx::Result<Option<GameRow>> {
    let Some(r) = sqlx::query(GAME_PREVIEW_SQL)
        .bind(id)
        .fetch_optional(db)
        .await?
    else {
        return Ok(None);
    };
    let id: String = r.try_get("id")?;
    let ext: Option<String> = r.try_get("thumbnail_ext")?;
    let version: i64 = r.try_get("thumbnail_version")?;
    let username: String = r.try_get("username")?;
    let display_name: String = r.try_get("display_name")?;
    Ok(Some(GameRow {
        thumbnail: thumbnail_url(&id, ext.as_deref(), version),
        title: clean(r.try_get::<&str, _>("title")?, TITLE_MAX),
        description: r.try_get("description")?,
        owner: person(&display_name, &username),
        id,
    }))
}

struct CollectionRow {
    id: String,
    /// Cleaned (`T`).
    title: String,
    description: String,
    owner: String,
}

async fn load_collection(db: &SqlitePool, id: &str) -> sqlx::Result<Option<CollectionRow>> {
    let Some(r) = sqlx::query(COLLECTION_PREVIEW_SQL)
        .bind(id)
        .fetch_optional(db)
        .await?
    else {
        return Ok(None);
    };
    let username: String = r.try_get("username")?;
    let display_name: String = r.try_get("display_name")?;
    Ok(Some(CollectionRow {
        id: r.try_get("id")?,
        title: clean(r.try_get::<&str, _>("title")?, TITLE_MAX),
        description: r.try_get("description")?,
        owner: person(&display_name, &username),
    }))
}

/// `(thumbnail path, cleaned game title)` of the first row of a cover / tag image statement.
async fn first_thumbnail(
    db: &SqlitePool,
    sql: &str,
    key: &str,
) -> sqlx::Result<Option<(String, String)>> {
    let Some(r) = sqlx::query(sql).bind(key).fetch_optional(db).await? else {
        return Ok(None);
    };
    let id: String = r.try_get("id")?;
    let ext: Option<String> = r.try_get("thumbnail_ext")?;
    let version: i64 = r.try_get("thumbnail_version")?;
    let title = clean(r.try_get::<&str, _>("title")?, TITLE_MAX);
    Ok(thumbnail_url(&id, ext.as_deref(), version).map(|p| (p, title)))
}

/// Spec § 0.3: the public data of `target`, or `None` when it is unknown or hidden (the page
/// then keeps the defaults).
pub async fn load_meta(state: &AppState, target: &PreviewTarget) -> AppResult<Option<PreviewMeta>> {
    let db = &state.db;
    match target {
        PreviewTarget::Game(id) => {
            let Some(g) = load_game(db, id).await? else {
                return Ok(None);
            };
            let mut description = clean(&g.description, DESCRIPTION_MAX);
            if description.is_empty() {
                description = clean(
                    &format!("A game by {} on {SITE_NAME}.", g.owner),
                    DESCRIPTION_MAX,
                );
            }
            Ok(Some(PreviewMeta {
                image: g.thumbnail.map(|p| (p, g.title.clone(), true)),
                path: format!("/games/{}", g.id),
                title: g.title,
                description,
                og_type: "website",
            }))
        }
        PreviewTarget::Profile {
            username_lower,
            section,
        } => {
            let Some(r) = sqlx::query(PROFILE_PREVIEW_SQL)
                .bind(username_lower)
                .fetch_optional(db)
                .await?
            else {
                return Ok(None);
            };
            let id: String = r.try_get("id")?;
            let username: String = r.try_get("username")?;
            let display_name: String = r.try_get("display_name")?;
            let n = person(&display_name, &username);
            let mut description = clean(r.try_get::<&str, _>("bio")?, DESCRIPTION_MAX);
            if description.is_empty() {
                description = clean(
                    &format!("{n} on {SITE_NAME}: games, posts and collections."),
                    DESCRIPTION_MAX,
                );
            }
            let banner = banner_url(
                &id,
                r.try_get::<Option<&str>, _>("banner_ext")?,
                r.try_get("banner_version")?,
            );
            let avatar = avatar_url(
                &id,
                r.try_get::<Option<&str>, _>("avatar_ext")?,
                r.try_get("avatar_version")?,
            );
            let image = match (banner, avatar) {
                (Some(b), _) => Some((b, clean(&format!("{n}'s banner"), TITLE_MAX), true)),
                (None, Some(a)) => Some((a, n.clone(), false)),
                (None, None) => None,
            };
            let mut path = format!("/u/{username}");
            if let Some(s) = section {
                path.push('/');
                path.push_str(s);
            }
            Ok(Some(PreviewMeta {
                title: clean(&format!("{n} (@{username})"), TITLE_MAX),
                description,
                og_type: "profile",
                path,
                image,
            }))
        }
        PreviewTarget::Post(id) => {
            let Some(r) = sqlx::query(POST_PREVIEW_SQL)
                .bind(id)
                .fetch_optional(db)
                .await?
            else {
                return Ok(None);
            };
            let author_id: String = r.try_get("a_id")?;
            let username: String = r.try_get("username")?;
            let display_name: String = r.try_get("display_name")?;
            let n = person(&display_name, &username);
            let game_id: Option<String> = r.try_get("game_id")?;
            let collection_id: Option<String> = r.try_get("collection_id")?;
            let title = clean(&format!("Post by {n} (@{username})"), TITLE_MAX);
            // F038: the first image wins (full size, large card), with its alt or the title.
            let images: Vec<(String, String, String)> = sqlx::query_as(POST_IMAGES_PREVIEW_SQL)
                .bind(id)
                .fetch_all(db)
                .await?;
            let mut image = None;
            if let Some((iid, ext, alt)) = images.first() {
                let mut a = clean(alt, DESCRIPTION_MAX);
                if a.is_empty() {
                    a = title.clone();
                }
                image = Some((post_image_url(iid, ext), a, true));
            }
            // Otherwise the F041 rule. Hidden attachments contribute nothing: the loaders return
            // `None` for them.
            if image.is_none()
                && let Some(gid) = game_id.as_deref()
                && let Some(g) = load_game(db, gid).await?
                && let Some(thumb) = g.thumbnail
            {
                image = Some((thumb, g.title, true));
            } else if image.is_none()
                && let Some(cid) = collection_id.as_deref()
                && let Some(c) = load_collection(db, cid).await?
                && let Some((thumb, _)) = first_thumbnail(db, COLLECTION_COVER_SQL, &c.id).await?
            {
                image = Some((thumb, c.title, true));
            }
            if image.is_none() {
                image = avatar_url(
                    &author_id,
                    r.try_get::<Option<&str>, _>("avatar_ext")?,
                    r.try_get("avatar_version")?,
                )
                .map(|a| (a, n.clone(), false));
            }
            let mut description = clean(r.try_get::<&str, _>("body")?, DESCRIPTION_MAX);
            if description.is_empty() && !images.is_empty() {
                // F038: an image-only post.
                description = clean(
                    &if images.len() == 1 {
                        format!("{n} shared an image.")
                    } else {
                        format!("{n} shared {} images.", images.len())
                    },
                    DESCRIPTION_MAX,
                );
            }
            Ok(Some(PreviewMeta {
                title,
                description,
                og_type: "article",
                path: format!("/p/{id}"),
                image,
            }))
        }
        PreviewTarget::Collection(id) => {
            let Some(c) = load_collection(db, id).await? else {
                return Ok(None);
            };
            let mut description = clean(&c.description, DESCRIPTION_MAX);
            if description.is_empty() {
                description = clean(
                    &format!("A collection by {} on {SITE_NAME}.", c.owner),
                    DESCRIPTION_MAX,
                );
            }
            let image = first_thumbnail(db, COLLECTION_COVER_SQL, &c.id)
                .await?
                .map(|(p, _)| (p, c.title.clone(), true));
            Ok(Some(PreviewMeta {
                path: format!("/c/{}", c.id),
                title: c.title,
                description,
                og_type: "website",
                image,
            }))
        }
        PreviewTarget::Tag(tag) => {
            let Ok(snapshot) = state.tags.read(db, state.config.creators_ttl).await else {
                return Ok(None);
            };
            let Some(n) = snapshot.count_of(tag).filter(|&n| n >= 1) else {
                return Ok(None);
            };
            let description = if n == 1 {
                format!("1 game tagged #{tag} on {SITE_NAME}.")
            } else {
                format!("{} games tagged #{tag} on {SITE_NAME}.", thousands(n))
            };
            let image = first_thumbnail(db, TAG_IMAGE_SQL, tag)
                .await?
                .map(|(p, alt)| (p, alt, true));
            Ok(Some(PreviewMeta {
                title: clean(&format!("#{tag}"), TITLE_MAX),
                description: clean(&description, DESCRIPTION_MAX),
                og_type: "website",
                path: format!("/tags/{}", encode_component(tag)),
                image,
            }))
        }
    }
}

// ---------------------------------------------------------------------------
// Caches
// ---------------------------------------------------------------------------

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

struct BlockCache {
    /// Bumped by [`PreviewCache::clear`]: a lookup that started before a clear doesn't store
    /// its (possibly stale) result.
    generation: u64,
    entries: HashMap<String, (Instant, Option<Arc<str>>)>,
}

/// `index.html` bytes, keyed by `(mtime, len)`, with the marker range (`start..end`).
type TemplateEntry = (SystemTime, u64, Arc<[u8]>, Option<(usize, usize)>);

/// The rendered-block cache (`AppState.previews`, spec § 0.8) and the `index.html` template.
///
/// Values are the rendered block, or `None` for "serve the default", so misses are cached too.
/// The template is never part of a value. The mutexes are never held across an `.await`.
#[derive(Clone)]
pub struct PreviewCache {
    blocks: Arc<Mutex<BlockCache>>,
    template: Arc<Mutex<Option<TemplateEntry>>>,
    ttl: Duration,
    max: usize,
}

impl Default for PreviewCache {
    fn default() -> Self {
        Self::new()
    }
}

impl PreviewCache {
    pub fn new() -> Self {
        Self::with_limits(PREVIEW_TTL, PREVIEW_CACHE_MAX)
    }

    /// A cache with another TTL and size (unit tests).
    pub fn with_limits(ttl: Duration, max: usize) -> Self {
        Self {
            blocks: Arc::new(Mutex::new(BlockCache {
                generation: 0,
                entries: HashMap::new(),
            })),
            template: Arc::new(Mutex::new(None)),
            ttl,
            max,
        }
    }

    /// A fresh entry: `Some(Some(block))`, `Some(None)` (a cached miss) or `None` (not cached).
    pub fn get(&self, key: &str) -> Option<Option<Arc<str>>> {
        let mut c = lock(&self.blocks);
        match c.entries.get(key) {
            Some((at, v)) if at.elapsed() < self.ttl => Some(v.clone()),
            Some(_) => {
                c.entries.remove(key);
                None
            }
            None => None,
        }
    }

    /// The current generation; pass it to [`PreviewCache::insert`].
    pub fn generation(&self) -> u64 {
        lock(&self.blocks).generation
    }

    /// Store `value` unless [`PreviewCache::clear`] ran since `generation` was read (returns
    /// whether it was stored). When full: expired entries are dropped, then everything.
    pub fn insert(&self, generation: u64, key: String, value: Option<Arc<str>>) -> bool {
        let mut c = lock(&self.blocks);
        if c.generation != generation {
            return false;
        }
        if c.entries.len() >= self.max && !c.entries.contains_key(&key) {
            let ttl = self.ttl;
            c.entries.retain(|_, (at, _)| at.elapsed() < ttl);
            if c.entries.len() >= self.max {
                c.entries.clear();
            }
        }
        c.entries.insert(key, (Instant::now(), value));
        true
    }

    /// Drop every entry (after a write that can hide or change a target).
    pub fn clear(&self) {
        let mut c = lock(&self.blocks);
        c.generation = c.generation.wrapping_add(1);
        c.entries.clear();
    }

    /// Entries held (expired ones included until they are looked up or evicted).
    pub fn len(&self) -> usize {
        lock(&self.blocks).entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// The template bytes and marker range, re-validated against the file's `(mtime, len)`.
    async fn template(&self, path: &Path) -> std::io::Result<(Arc<[u8]>, Option<(usize, usize)>)> {
        let meta = tokio::fs::metadata(path).await?;
        let mtime = meta.modified()?;
        let len = meta.len();
        if let Some((m, l, bytes, markers)) = &*lock(&self.template)
            && *m == mtime
            && *l == len
        {
            return Ok((bytes.clone(), *markers));
        }
        let bytes: Arc<[u8]> = tokio::fs::read(path).await?.into();
        let markers = find_markers(&bytes);
        let mut t = lock(&self.template);
        let already = matches!(&*t, Some((m, l, _, _)) if *m == mtime && *l == len);
        if !already {
            if markers.is_none() {
                tracing::warn!("index.html has no <!-- pf:meta --> markers; link previews are off");
            }
            *t = Some((mtime, len, bytes.clone(), markers));
        }
        Ok((bytes, markers))
    }
}

fn find(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    hay.get(from..)?
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|i| i + from)
}

/// The first `<!-- pf:meta -->` and the first `<!-- /pf:meta -->` after it: the replaced range,
/// markers included.
fn find_markers(bytes: &[u8]) -> Option<(usize, usize)> {
    let start = find(bytes, META_START.as_bytes(), 0)?;
    let end = find(bytes, META_END.as_bytes(), start + META_START.len())?;
    Some((start, end + META_END.len()))
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

/// The `index.html` page for any SPA path (spec § 0.8): with the target's block for a matched,
/// resolved target; otherwise today's `ServeFile` response (conditional requests included).
/// Never reads cookies or `Authorization`.
pub async fn spa_page(State(state): State<AppState>, req: Request) -> Response {
    let Some(dir) = state.config.web_dist.as_deref() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let index = dir.join("index.html");
    if let Some(target) = match_route(req.uri().path())
        && let Some(body) = injected(&state, &index, &target).await
    {
        // HEAD: the headers only, like `ServeFile` (`Content-Length` of the page, no body).
        let len = body.len();
        let mut res = if req.method() == Method::HEAD {
            Response::new(Body::empty())
        } else {
            Response::new(Body::from(body))
        };
        let h = res.headers_mut();
        h.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        );
        h.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
        return res;
    }
    serve_index(index, req).await
}

/// The page with the block swapped in, or `None` for the default response.
async fn injected(state: &AppState, index: &Path, target: &PreviewTarget) -> Option<Vec<u8>> {
    let (bytes, markers) = state.previews.template(index).await.ok()?;
    let (start, end) = markers?;
    let key = target.cache_key();
    let block = match state.previews.get(&key) {
        Some(v) => v,
        None => {
            let generation = state.previews.generation();
            match load_meta(state, target).await {
                Ok(meta) => {
                    let origin = state.config.public_origin.as_deref();
                    let v = meta.map(|m| Arc::<str>::from(render_block(&m, origin)));
                    state.previews.insert(generation, key, v.clone());
                    v
                }
                Err(e) => {
                    tracing::warn!(error = %e, "link preview lookup failed; serving the default page");
                    return None;
                }
            }
        }
    }?;
    let mut out = Vec::with_capacity(bytes.len() - (end - start) + block.len());
    out.extend_from_slice(&bytes[..start]);
    out.extend_from_slice(block.as_bytes());
    out.extend_from_slice(&bytes[end..]);
    Some(out)
}

/// Review 5 M1 behaviour: `index.html` as a file (`Last-Modified`, 304s, 404 when missing).
async fn serve_index(index: PathBuf, req: Request) -> Response {
    match ServeFile::new(index).oneshot(req).await {
        Ok(res) => res.map(Body::new),
        Err(never) => match never {},
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_rules() {
        assert_eq!(clean("  a\n\tb  \r\n c ", 200), "a b c");
        assert_eq!(
            clean("x\u{202E}y\u{200B}z\u{FEFF}\u{0}\u{85}w", 200),
            "x y z w"
        );
        assert_eq!(
            clean("a\u{2028}b\u{2029}c\u{061C}d\u{2066}e", 200),
            "a b c d e"
        );
        assert_eq!(clean("\u{202E}\u{200F}\n", 200), "");
        let s200 = "a".repeat(200);
        assert_eq!(clean(&s200, 200), s200);
        let s201 = "b".repeat(201);
        let c = clean(&s201, 200);
        assert_eq!(c.chars().count(), 200);
        assert_eq!(c, format!("{}…", "b".repeat(199)));
        // Multibyte text is cut by code points.
        let e = "é".repeat(250);
        let c = clean(&e, 200);
        assert_eq!(c.chars().count(), 200);
        assert!(c.ends_with("é…"));
        // Trailing whitespace before the ellipsis is trimmed.
        let mut w = "a".repeat(198);
        w.push_str(" bbbbb");
        assert_eq!(clean(&w, 200), format!("{}…", "a".repeat(198)));
        assert_eq!(clean("abc", 0), "");
    }

    #[test]
    fn escape_all_five() {
        assert_eq!(
            escape(r#"<a href="x">Tom & Jerry's</a>"#),
            "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;"
        );
        assert_eq!(escape("é · ok"), "é · ok");
    }

    #[test]
    fn encode_component_like_js() {
        assert_eq!(encode_component("a/b"), "a%2Fb");
        assert_eq!(encode_component("c++"), "c%2B%2B");
        assert_eq!(encode_component("tower defense"), "tower%20defense");
        assert_eq!(encode_component("é"), "%C3%A9");
        assert_eq!(encode_component("'()*!~-_."), "'()*!~-_.");
        assert_eq!(encode_component("#?&="), "%23%3F%26%3D");
    }

    #[test]
    fn thousands_separators() {
        assert_eq!(thousands(0), "0");
        assert_eq!(thousands(999), "999");
        assert_eq!(thousands(1234), "1,234");
        assert_eq!(thousands(1234567), "1,234,567");
    }

    fn game(id: &str) -> Option<PreviewTarget> {
        Some(PreviewTarget::Game(id.into()))
    }

    fn profile(u: &str, section: Option<&'static str>) -> Option<PreviewTarget> {
        Some(PreviewTarget::Profile {
            username_lower: u.into(),
            section,
        })
    }

    #[test]
    fn match_route_patterns() {
        assert_eq!(match_route("/games/abc-1_2"), game("abc-1_2"));
        assert_eq!(match_route("/GAMES/abc/"), game("abc"));
        assert_eq!(match_route("/g%61mes/abc"), game("abc"));
        assert_eq!(
            match_route(&format!("/games/{}", "a".repeat(64))),
            game(&"a".repeat(64))
        );
        assert_eq!(match_route(&format!("/games/{}", "a".repeat(65))), None);
        assert_eq!(match_route("/games/x/edit"), None);
        assert_eq!(match_route("/games/bad!id"), None);
        assert_eq!(match_route("/games/"), None);
        assert_eq!(match_route("/games//"), None);
        assert_eq!(match_route("/games/a//"), None);
        assert_eq!(match_route("/p/P1"), Some(PreviewTarget::Post("P1".into())));
        assert_eq!(match_route("/P/x/"), Some(PreviewTarget::Post("x".into())));
        assert_eq!(
            match_route("/c/c1"),
            Some(PreviewTarget::Collection("c1".into()))
        );
        assert_eq!(match_route("/u/Mia"), profile("mia", None));
        assert_eq!(match_route("/U/MIA/Posts/"), profile("mia", Some("posts")));
        for s in SECTIONS {
            assert_eq!(match_route(&format!("/u/mia/{s}")), profile("mia", Some(s)));
        }
        assert_eq!(match_route("/u/ab"), None);
        assert_eq!(match_route(&format!("/u/{}", "a".repeat(25))), None);
        assert_eq!(match_route("/u/mi-a"), None);
        assert_eq!(match_route("/u/mia/followers"), None);
        assert_eq!(match_route("/u/mia/posts/x"), None);
        assert_eq!(
            match_route("/tags/Puzzle"),
            Some(PreviewTarget::Tag("puzzle".into()))
        );
        assert_eq!(
            match_route("/tags/%20Tower%20Defense%20"),
            Some(PreviewTarget::Tag("tower defense".into()))
        );
        assert_eq!(
            match_route("/tags/a%2Fb"),
            Some(PreviewTarget::Tag("a/b".into()))
        );
        assert_eq!(
            match_route("/tags/%C3%A9"),
            Some(PreviewTarget::Tag("é".into()))
        );
        assert_eq!(match_route("/tags/%20"), None);
        assert!(match_route(&format!("/tags/{}", "t".repeat(24))).is_some());
        assert_eq!(match_route(&format!("/tags/{}", "t".repeat(25))), None);
        assert_eq!(match_route("/tags/%zz"), None);
        assert_eq!(match_route("/tags/%C3"), None);
        assert_eq!(match_route("/tags/%4"), None);
        assert_eq!(match_route("/tags"), None);
        assert_eq!(match_route("/tags/"), None);
        assert_eq!(match_route("/"), None);
        assert_eq!(match_route("/index.html"), None);
        assert_eq!(match_route("/browse"), None);
        assert_eq!(match_route("games/abc"), None);
        assert_eq!(match_route("//games/abc"), None);
    }

    #[test]
    fn cache_keys() {
        assert_eq!(game("a").unwrap().cache_key(), "g:a");
        assert_eq!(profile("mia", None).unwrap().cache_key(), "u:mia:");
        assert_eq!(
            profile("mia", Some("posts")).unwrap().cache_key(),
            "u:mia:posts"
        );
        assert_eq!(PreviewTarget::Post("p".into()).cache_key(), "p:p");
        assert_eq!(PreviewTarget::Collection("c".into()).cache_key(), "c:c");
        assert_eq!(PreviewTarget::Tag("a/b".into()).cache_key(), "t:a/b");
    }

    fn meta(image: Option<(String, String, bool)>) -> PreviewMeta {
        PreviewMeta {
            title: "Space Dodge".into(),
            description: "Dodge <rocks>".into(),
            og_type: "website",
            path: "/games/g1".into(),
            image,
        }
    }

    #[test]
    fn render_block_order() {
        let img = Some((
            "/media/thumbnails/g1.png?v=1".to_string(),
            "Space Dodge".to_string(),
            true,
        ));
        assert_eq!(
            render_block(&meta(img.clone()), Some("https://arcade.test")),
            "    <title>Space Dodge · Pixelforge Arcade</title>\n\
             \x20   <meta name=\"description\" content=\"Dodge &lt;rocks&gt;\" />\n\
             \x20   <link rel=\"canonical\" href=\"https://arcade.test/games/g1\" />\n\
             \x20   <meta property=\"og:site_name\" content=\"Pixelforge Arcade\" />\n\
             \x20   <meta property=\"og:type\" content=\"website\" />\n\
             \x20   <meta property=\"og:title\" content=\"Space Dodge\" />\n\
             \x20   <meta property=\"og:description\" content=\"Dodge &lt;rocks&gt;\" />\n\
             \x20   <meta property=\"og:url\" content=\"https://arcade.test/games/g1\" />\n\
             \x20   <meta property=\"og:image\" content=\"https://arcade.test/media/thumbnails/g1.png?v=1\" />\n\
             \x20   <meta property=\"og:image:alt\" content=\"Space Dodge\" />\n\
             \x20   <meta name=\"twitter:card\" content=\"summary_large_image\" />\n\
             \x20   <meta name=\"twitter:title\" content=\"Space Dodge\" />\n\
             \x20   <meta name=\"twitter:description\" content=\"Dodge &lt;rocks&gt;\" />\n\
             \x20   <meta name=\"twitter:image\" content=\"https://arcade.test/media/thumbnails/g1.png?v=1\" />\n\
             \x20   <meta name=\"twitter:image:alt\" content=\"Space Dodge\" />\n"
        );
        let no_origin = "    <title>Space Dodge · Pixelforge Arcade</title>\n\
             \x20   <meta name=\"description\" content=\"Dodge &lt;rocks&gt;\" />\n\
             \x20   <meta property=\"og:site_name\" content=\"Pixelforge Arcade\" />\n\
             \x20   <meta property=\"og:type\" content=\"website\" />\n\
             \x20   <meta property=\"og:title\" content=\"Space Dodge\" />\n\
             \x20   <meta property=\"og:description\" content=\"Dodge &lt;rocks&gt;\" />\n\
             \x20   <meta name=\"twitter:card\" content=\"summary\" />\n\
             \x20   <meta name=\"twitter:title\" content=\"Space Dodge\" />\n\
             \x20   <meta name=\"twitter:description\" content=\"Dodge &lt;rocks&gt;\" />\n";
        assert_eq!(render_block(&meta(img), None), no_origin);
        assert_eq!(render_block(&meta(None), None), no_origin);
        let with_origin_no_image = render_block(&meta(None), Some("https://arcade.test"));
        assert_eq!(with_origin_no_image.lines().count(), 11);
        assert!(with_origin_no_image.contains("<link rel=\"canonical\""));
        assert!(with_origin_no_image.contains("og:url"));
        assert!(!with_origin_no_image.contains("image"));
        assert!(with_origin_no_image.contains("content=\"summary\""));
        // A small (avatar) image keeps the summary card.
        let avatar = Some((
            "/media/avatars/u.png?v=2".to_string(),
            "Mia".to_string(),
            false,
        ));
        let b = render_block(&meta(avatar), Some("https://arcade.test"));
        assert!(b.contains("content=\"summary\""));
        assert!(b.contains("og:image\" content=\"https://arcade.test/media/avatars/u.png?v=2\""));
    }

    #[test]
    fn markers() {
        let s = b"a <!-- /pf:meta --> <!-- pf:meta -->x<!-- pf:meta -->y<!-- /pf:meta -->z";
        let (start, end) = find_markers(s).unwrap();
        assert_eq!(&s[..start], b"a <!-- /pf:meta --> ");
        assert_eq!(&s[end..], b"z");
        assert_eq!(find_markers(b"<!-- pf:meta --> only"), None);
        assert_eq!(find_markers(b"<!-- /pf:meta --> <!-- pf:meta -->"), None);
        assert_eq!(find_markers(b""), None);
    }

    #[test]
    fn cache_ttl_size_and_generation() {
        let c = PreviewCache::with_limits(Duration::from_secs(60), 3);
        let g = c.generation();
        assert!(c.insert(g, "a".into(), Some(Arc::from("A"))));
        assert!(c.insert(g, "b".into(), None));
        assert_eq!(c.get("a"), Some(Some(Arc::from("A"))));
        assert_eq!(c.get("b"), Some(None));
        assert_eq!(c.get("z"), None);
        assert!(c.insert(g, "c".into(), None));
        // Full and nothing expired: everything goes.
        assert!(c.insert(g, "d".into(), None));
        assert_eq!(c.len(), 1);
        assert_eq!(c.get("a"), None);
        // A clear invalidates lookups that started before it.
        c.clear();
        assert!(c.is_empty());
        assert!(!c.insert(g, "e".into(), None));
        assert_eq!(c.get("e"), None);
        assert!(c.insert(c.generation(), "e".into(), None));

        // Expired entries are dropped first.
        let c = PreviewCache::with_limits(Duration::ZERO, 2);
        let g = c.generation();
        c.insert(g, "a".into(), None);
        assert_eq!(c.get("a"), None, "expired");
        c.insert(g, "a".into(), None);
        c.insert(g, "b".into(), None);
        c.insert(g, "c".into(), None);
        assert_eq!(c.len(), 1);
    }
}
