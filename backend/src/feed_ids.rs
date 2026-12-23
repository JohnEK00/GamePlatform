//! F063 opaque feed ids (docs/ARCHITECTURE.md § F061 + F063 additions, "Part B: feed_ids.rs";
//! spec `docs/features/F061-staff-pick-notifications-and-opaque-feed-ids.md` § 0.7–0.9).
//!
//! `FeedItem.id` and the `GET /api/feed` cursor are a deterministic, authenticated encryption of
//! the `activity_events` rowid in the SIV style (a synthetic IV), under a key derived from
//! `JWT_SECRET`:
//! - `K = HMAC-SHA256(JWT_SECRET, "pixelforge feed id v1")`;
//! - `m` = the id as 8 bytes, big-endian;
//! - `tag = HMAC(K, 0x01 ‖ m)[..12]`, `pad = HMAC(K, 0x02 ‖ tag)[..8]`;
//! - token = lowercase hex of `tag ‖ (m XOR pad)` ([`FEED_ID_LEN`] = 40 characters).
//!
//! Decoding recomputes both HMACs, compares the tag in constant time and requires `m ≥ 1`, so a
//! token reveals nothing about the id, its order or the gaps between ids, and a forged or edited
//! one is rejected without a database lookup. Nothing is stored: the feed statements bind the
//! decoded id exactly as they bound the decimal cursor before.
//!
//! HMAC-SHA256 is RFC 2104 over `sha2` (no new crate), pinned by the RFC 4231 vectors below.

use sha2::{Digest, Sha256};

use crate::cursor::BAD_CURSOR;
use crate::error::{AppError, AppResult};

/// Characters of a token: hex of 12 tag bytes and 8 ciphertext bytes.
pub const FEED_ID_LEN: usize = 40;

/// SHA-256's block size (RFC 2104 `B`).
const BLOCK: usize = 64;
/// Tag bytes (96 bits).
const TAG_LEN: usize = 12;
/// The key derivation's message (domain separation from JWT signing and the F003 viewer hash).
const KEY_INFO: &[u8] = b"pixelforge feed id v1";

/// The inner and outer hash states of HMAC-SHA256 under one key, after absorbing the padded key
/// blocks (RFC 2104 `K ⊕ ipad`, `K ⊕ opad`). Each MAC of a short message then costs two
/// compressions.
#[derive(Clone)]
struct Hmac {
    inner: Sha256,
    outer: Sha256,
}

impl Hmac {
    fn new(key: &[u8]) -> Self {
        let mut block = [0u8; BLOCK];
        if key.len() > BLOCK {
            block[..32].copy_from_slice(&Sha256::digest(key));
        } else {
            block[..key.len()].copy_from_slice(key);
        }
        let mut ipad = [0x36u8; BLOCK];
        let mut opad = [0x5cu8; BLOCK];
        for i in 0..BLOCK {
            ipad[i] ^= block[i];
            opad[i] ^= block[i];
        }
        let mut inner = Sha256::new();
        inner.update(ipad);
        let mut outer = Sha256::new();
        outer.update(opad);
        Self { inner, outer }
    }

    /// `HMAC(key, prefix ‖ msg)`.
    fn mac(&self, prefix: u8, msg: &[u8]) -> [u8; 32] {
        let mut inner = self.inner.clone();
        inner.update([prefix]);
        inner.update(msg);
        let mut outer = self.outer.clone();
        outer.update(inner.finalize());
        outer.finalize().into()
    }
}

/// HMAC-SHA256 (RFC 2104 with SHA-256, block 64 bytes; a key longer than the block is hashed
/// first).
pub fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let h = Hmac::new(key);
    let mut inner = h.inner;
    inner.update(msg);
    let mut outer = h.outer;
    outer.update(inner.finalize());
    outer.finalize().into()
}

/// The feed id key `K` (held as its prepared HMAC states). Build it once per request with
/// [`FeedIdKey::from_secret`].
#[derive(Clone)]
pub struct FeedIdKey(Hmac);

impl FeedIdKey {
    /// `K = HMAC-SHA256(key = secret as UTF-8, msg = "pixelforge feed id v1")`.
    pub fn from_secret(secret: &str) -> Self {
        Self(Hmac::new(&hmac_sha256(secret.as_bytes(), KEY_INFO)))
    }

    /// The token of event id `id` (`id ≥ 1`): 40 lowercase hex characters.
    pub fn encode(&self, id: i64) -> String {
        debug_assert!(id >= 1, "feed ids are positive: {id}");
        self.seal(id.to_be_bytes())
    }

    /// `hex(tag ‖ (m XOR pad))` of any 8-byte `m` (tests build invalid ones with it).
    fn seal(&self, m: [u8; 8]) -> String {
        let full = self.0.mac(0x01, &m);
        let tag = &full[..TAG_LEN];
        let pad = self.0.mac(0x02, tag);
        let mut out = [0u8; TAG_LEN + 8];
        out[..TAG_LEN].copy_from_slice(tag);
        for i in 0..8 {
            out[TAG_LEN + i] = m[i] ^ pad[i];
        }
        hex_lower(&out)
    }

    /// The event id of a token from [`encode`](Self::encode) under this key; `None` for
    /// anything else: not exactly 40 characters of `[0-9a-f]` (uppercase is rejected), a tag
    /// that doesn't match (compared in constant time), or an id below 1.
    pub fn decode(&self, token: &str) -> Option<i64> {
        let raw = unhex_lower::<{ TAG_LEN + 8 }>(token)?;
        let (tag, c) = raw.split_at(TAG_LEN);
        let pad = self.0.mac(0x02, tag);
        let mut m = [0u8; 8];
        for i in 0..8 {
            m[i] = c[i] ^ pad[i];
        }
        let want = self.0.mac(0x01, &m);
        let diff = tag
            .iter()
            .zip(&want[..TAG_LEN])
            .fold(0u8, |acc, (a, b)| acc | (a ^ b));
        let id = i64::from_be_bytes(m);
        (diff == 0 && id >= 1).then_some(id)
    }
}

/// Lowercase hex.
fn hex_lower(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push(DIGITS[usize::from(b >> 4)] as char);
        s.push(DIGITS[usize::from(b & 0x0f)] as char);
    }
    s
}

/// The `N` bytes of exactly `2N` characters of `[0-9a-f]`; `None` otherwise.
fn unhex_lower<const N: usize>(s: &str) -> Option<[u8; N]> {
    let s = s.as_bytes();
    if s.len() != 2 * N {
        return None;
    }
    let nibble = |c: u8| match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        _ => None,
    };
    let mut out = [0u8; N];
    for (i, pair) in s.chunks_exact(2).enumerate() {
        out[i] = (nibble(pair[0])? << 4) | nibble(pair[1])?;
    }
    Some(out)
}

/// A parsed `GET /api/feed` cursor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FeedCursor {
    /// A token of this server's key: the event id (an exclusive bound).
    Opaque(i64),
    /// A pre-F063 decimal cursor (spec § 0.8): bound as `min(n, max_event_id + 1)`.
    Legacy(i64),
}

/// The `cursor` query value (spec § 0.9): trimmed; absent or blank → `None` (the first page);
/// 40 characters of `[0-9a-f]` that decode under `key` → [`FeedCursor::Opaque`]; 1–19 ASCII
/// digits parsing to an `i64 ≥ 1` → [`FeedCursor::Legacy`]; anything else → 400 `bad_request`
/// [`BAD_CURSOR`] (`cursor is invalid`).
pub fn parse_feed_cursor(key: &FeedIdKey, v: Option<&str>) -> AppResult<Option<FeedCursor>> {
    let v = v.map(str::trim).unwrap_or("");
    if v.is_empty() {
        return Ok(None);
    }
    let bad = || AppError::BadRequest(BAD_CURSOR.into());
    if v.len() == FEED_ID_LEN && v.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return key
            .decode(v)
            .map(|id| Some(FeedCursor::Opaque(id)))
            .ok_or_else(bad);
    }
    if (1..=19).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_digit()) {
        return match v.parse::<i64>() {
            Ok(n) if n >= 1 => Ok(Some(FeedCursor::Legacy(n))),
            _ => Err(bad()),
        };
    }
    Err(bad())
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    fn unhex(s: &str) -> Vec<u8> {
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn hmac_matches_rfc_4231() {
        // Test case 1.
        assert_eq!(
            hex_lower(&hmac_sha256(&[0x0b; 20], b"Hi There")),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
        // Test case 2.
        assert_eq!(
            hex_lower(&hmac_sha256(b"Jefe", b"what do ya want for nothing?")),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        // Test case 6: a 131-byte key, longer than the block.
        assert_eq!(
            hex_lower(&hmac_sha256(
                &[0xaa; 131],
                b"Test Using Larger Than Block-Size Key - Hash Key First"
            )),
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );
        // The prepared states give the same MAC as the one-shot function.
        let h = Hmac::new(b"Jefe");
        let mut msg = vec![0x01];
        msg.extend_from_slice(b"abc");
        assert_eq!(h.mac(0x01, b"abc"), hmac_sha256(b"Jefe", &msg));
        assert_eq!(unhex("0bff"), [0x0b, 0xff]);
    }

    #[test]
    fn key_is_the_hmac_of_the_info() {
        let k = hmac_sha256(b"s3cret", KEY_INFO);
        let direct = Hmac::new(&k).mac(0x01, &7i64.to_be_bytes());
        let via_key = FeedIdKey::from_secret("s3cret")
            .0
            .mac(0x01, &7i64.to_be_bytes());
        assert_eq!(direct, via_key);
    }

    #[test]
    fn round_trips() {
        let key = FeedIdKey::from_secret("round trip");
        for id in [1, 2, 1 << 31, (1 << 53) + 1, i64::MAX] {
            let t = key.encode(id);
            assert_eq!(t.len(), FEED_ID_LEN);
            assert_eq!(key.decode(&t), Some(id), "{id}");
            // Deterministic.
            assert_eq!(key.encode(id), t);
        }
    }

    #[test]
    fn consecutive_ids_give_distinct_tokens_and_tags() {
        let key = FeedIdKey::from_secret("distinct");
        let mut tokens = HashSet::new();
        let mut tags = HashSet::new();
        for id in 1..=100_000i64 {
            let t = key.encode(id);
            assert!(
                t.len() == 40 && t.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
                "{t}"
            );
            tags.insert(t[..24].to_string());
            tokens.insert(t);
        }
        assert_eq!(tokens.len(), 100_000);
        assert_eq!(tags.len(), 100_000);
    }

    #[test]
    fn every_single_character_change_fails() {
        let key = FeedIdKey::from_secret("tamper");
        let t = key.encode(123_456);
        let hex = b"0123456789abcdef";
        let mut tried = 0;
        for pos in 0..FEED_ID_LEN {
            for &c in hex {
                if t.as_bytes()[pos] == c {
                    continue;
                }
                let mut b = t.clone().into_bytes();
                b[pos] = c;
                let changed = String::from_utf8(b).unwrap();
                assert_eq!(key.decode(&changed), None, "{changed}");
                tried += 1;
            }
        }
        assert_eq!(tried, 40 * 15);
    }

    #[test]
    fn malformed_tokens_fail() {
        let key = FeedIdKey::from_secret("format");
        let t = key.encode(42);
        assert_eq!(key.decode(&t.to_uppercase()), None);
        // Only some characters uppercase (a token with a letter in it).
        let upper_one: String = {
            let i = t.find(|c: char| c.is_ascii_lowercase()).unwrap();
            let mut s = t.clone();
            s.replace_range(i..=i, &t[i..=i].to_uppercase());
            s
        };
        assert_eq!(key.decode(&upper_one), None);
        assert_eq!(key.decode(&t[..39]), None);
        assert_eq!(key.decode(&format!("{t}0")), None);
        assert_eq!(key.decode(&format!("{}g", &t[..39])), None);
        assert_eq!(key.decode(&format!("{}-", &t[..39])), None);
        // Non-ASCII: 40 bytes with a two-byte character, and 40 characters.
        assert_eq!(key.decode(&format!("{}é", &t[..38])), None);
        assert_eq!(key.decode(&format!("{}é", &t[..39])), None);
        assert_eq!(key.decode(""), None);
        assert_eq!(key.decode(&" ".repeat(40)), None);
    }

    #[test]
    fn another_key_rejects_the_token() {
        let a = FeedIdKey::from_secret("a");
        let b = FeedIdKey::from_secret("b");
        let t = a.encode(99);
        assert_eq!(b.decode(&t), None);
        assert_ne!(b.encode(99), t);
    }

    #[test]
    fn hand_built_tokens_of_non_positive_ids_fail() {
        let key = FeedIdKey::from_secret("zero");
        for m in [0i64, -1, -5, i64::MIN] {
            let t = key.seal(m.to_be_bytes());
            assert_eq!(t.len(), FEED_ID_LEN);
            assert_eq!(key.decode(&t), None, "{m}");
        }
        // The same construction of a positive id decodes (the test builds valid tokens).
        assert_eq!(key.decode(&key.seal(5i64.to_be_bytes())), Some(5));
    }

    #[test]
    fn parses_feed_cursors() {
        let key = FeedIdKey::from_secret("cursor");
        assert_eq!(parse_feed_cursor(&key, None).unwrap(), None);
        assert_eq!(parse_feed_cursor(&key, Some("")).unwrap(), None);
        assert_eq!(parse_feed_cursor(&key, Some("   ")).unwrap(), None);
        let t = key.encode(77);
        assert_eq!(
            parse_feed_cursor(&key, Some(&t)).unwrap(),
            Some(FeedCursor::Opaque(77))
        );
        assert_eq!(
            parse_feed_cursor(&key, Some(&format!(" {t} "))).unwrap(),
            Some(FeedCursor::Opaque(77))
        );
        assert_eq!(
            parse_feed_cursor(&key, Some("42")).unwrap(),
            Some(FeedCursor::Legacy(42))
        );
        assert_eq!(
            parse_feed_cursor(&key, Some("9223372036854775807")).unwrap(),
            Some(FeedCursor::Legacy(i64::MAX))
        );
        let other = FeedIdKey::from_secret("other").encode(77);
        for bad in [
            "0",
            "-5",
            "abc",
            "12345678901234567890",
            "9223372036854775808",
            "+5",
            "4 2",
            "1e3",
            &t.to_uppercase(),
            &t[..39],
            &other,
        ] {
            match parse_feed_cursor(&key, Some(bad)) {
                Err(AppError::BadRequest(m)) => assert_eq!(m, "cursor is invalid", "{bad}"),
                other => panic!("{bad}: {other:?}"),
            }
        }
    }
}
