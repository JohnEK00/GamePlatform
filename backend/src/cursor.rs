//! Opaque keyset cursors shared by the keyset-paged lists (review 18, F054): the F055 saved
//! posts (`saved_posts`), the F054 tag posts (`routes::tags`) and the F007 notifications
//! (`notifications::Cursor`).
//!
//! A cursor is base64url (no padding) of `"{at}|{key}"`: `at` is a stored stamp (RFC3339 millis
//! `Z`, exactly as stored) and `key` the row's public id that breaks ties. Both are values of the
//! page's last row, which the caller may already see in the response, so a cursor never reveals
//! anything global (no rowid or count of anyone else's rows). Parsing is strict: anything that
//! [`encode`] can't have produced is rejected, and every value is only ever bound, never spliced.

use crate::error::{AppError, AppResult};
use crate::notifications as notif;

/// The 400 message of the saved-posts and tag-posts lists.
pub const BAD_CURSOR: &str = "cursor is invalid";

/// Longest `key` accepted (post ids are 36-character UUIDs; notification ids are 24 lowercase hex
/// characters since F062, and legacy decimal keys are accepted by `notifications::Cursor`).
pub const KEY_MAX: usize = 64;

/// The opaque cursor of `(at, key)`.
pub fn encode(at: &str, key: &str) -> String {
    notif::b64url_encode(format!("{at}|{key}").as_bytes())
}

/// The `(at, key)` of a cursor from [`encode`]; `None` for anything else: bad base64url, not
/// UTF-8, no `|` or more than one, `at` not a canonical stored stamp, or `key` not 1–[`KEY_MAX`]
/// characters of `[0-9A-Za-z_-]`.
pub fn decode(v: &str) -> Option<(String, String)> {
    let raw = String::from_utf8(notif::b64url_decode(v)?).ok()?;
    let (at, key) = raw.split_once('|')?;
    // Exactly a stored stamp (RFC3339 millis `Z`).
    let parsed = chrono::DateTime::parse_from_rfc3339(at).ok()?;
    if notif::stamp(parsed.with_timezone(&chrono::Utc)) != at {
        return None;
    }
    let key_ok = (1..=KEY_MAX).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    key_ok.then(|| (at.to_string(), key.to_string()))
}

/// A `cursor` query value: absent or blank → `None` (the first page); one of [`encode`]'s →
/// `(at, key)`; anything else → 400 `bad_request` [`BAD_CURSOR`].
pub fn parse(v: Option<&str>) -> AppResult<Option<(String, String)>> {
    let v = v.map(str::trim).unwrap_or("");
    if v.is_empty() {
        return Ok(None);
    }
    decode(v)
        .map(Some)
        .ok_or_else(|| AppError::BadRequest(BAD_CURSOR.into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const AT: &str = "2026-12-22T10:00:00.123Z";

    #[test]
    fn round_trip_is_opaque_and_url_safe() {
        for key in [
            "p1",
            "0b7e2c1a-5f43-4c56-9d1e-2a3b4c5d6e7f",
            "42",
            &"x".repeat(64),
        ] {
            let c = encode(AT, key);
            assert!(!c.contains(AT) && !c.contains('|'), "{c}");
            assert!(
                c.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
                "{c}"
            );
            assert_eq!(decode(&c), Some((AT.to_string(), key.to_string())));
            assert_eq!(
                parse(Some(&c)).unwrap(),
                Some((AT.to_string(), key.to_string()))
            );
        }
    }

    #[test]
    fn blank_is_the_first_page_and_junk_is_a_400() {
        assert_eq!(parse(None).unwrap(), None);
        assert_eq!(parse(Some("")).unwrap(), None);
        assert_eq!(parse(Some("  ")).unwrap(), None);
        let enc = |s: &str| notif::b64url_encode(s.as_bytes());
        for bad in [
            "42".to_string(),
            "x".to_string(),
            "!!!".to_string(),
            enc(AT),
            enc(&format!("{AT}|")),
            enc("|p1"),
            enc("2026-12-22T10:00:00Z|p1"),
            enc("2026-12-22T10:00:00.123+00:00|p1"),
            enc("2026-13-22T10:00:00.123Z|p1"),
            enc(&format!("{AT}|{}", "x".repeat(65))),
            enc(&format!("{AT}|p 1")),
            enc(&format!("{AT}|p%1")),
            enc(&format!("{AT}|a|b")),
            "A".repeat(300),
        ] {
            assert!(decode(&bad).is_none(), "{bad}");
            match parse(Some(&bad)) {
                Err(AppError::BadRequest(m)) => assert_eq!(m, BAD_CURSOR),
                other => panic!("{bad}: {other:?}"),
            }
        }
    }
}
