# F061 + F063: Staff pick notifications, and opaque feed ids

Status: **specced** (2026-12-23, against main `9ecfef2`). Size: **M** (two S items in one round: backend, frontend, desktop verification). Engine: none.

Two small items that share no code paths:
- **F061 (Part A, the F047 follow-up):** when an admin adds a game to the home picks, its creator gets a notification: `Space Dodge is a staff pick on the home page`. It's sent once per game, never for reorders, and withdrawn if the pick is removed while it's still unread. There's a new `homePicks` setting (default on), and game mutes apply. The picking admin is never named or stored in the notification.
- **F063 (Part B, the F062 follow-up):** `FeedItem.id` and the `GET /api/feed` cursor stop being the global `activity_events` rowid. The server encrypts the rowid with a key derived from its existing secret, giving a 40-character hex token. It decrypts the cursor back to the rowid, so **`FEED_SQL`, `feed_tags_sql` and `merge_feed_rows` stay byte-identical**. Nothing is stored and nothing is written per event. Legacy decimal cursors are still accepted during a transition, clamped so they can't be used to probe new events.

Size breakdown:
- **backend:**
  - migration `0047_f061_f063.sql`: one settings column, and a one-row table holding the legacy cursor cap;
  - Part A: `src/notifications.rs` (a kind, the setting, the item shape), `src/routes/notifications.rs` (the settings field), `src/routes/home.rs` (the hook in the PUT);
  - Part B: `src/feed_ids.rs` (new: the keyed encoding and the cursor parser), `src/routes/feed.rs` (parse at the entry, encode at the exit; nothing else);
  - tests: `tests/f061.rs`, `tests/f063.rs` and the ignored `tests/f063/cost.rs` (all new), plus existing feed tests that parse `FeedItem.id` as an integer.
- **frontend:**
  - Part A: the `homePicked` summary, icon and game thumbnail, the `homePicks` switch, and one sentence on the Home picks page;
  - Part B: the `FeedItem.id` doc comment and regression tests. No behaviour change.
- **desktop:** one verification test covering both parts. No source changes.

Contracts:
- `docs/API.md` § F061 additions and § F063 additions;
- `docs/ARCHITECTURE.md` § F061 + F063 additions;
- `docs/GAME_FORMAT.md`: none.

Depends on: F007/F018 (notifications, settings, mutes, group dedupe and withdrawal), F047 (home picks), F002/F059 (the feed and both feed statements), the feed cost round (`9ecfef2`), and F062 (the opaque-id precedent). All shipped.

**Migration: `0047_f061_f063.sql`.** `0041` is reserved by F060 (in flight in another session), `0042`–`0046` are taken. `0048_tag_activity_kind.sql` is the review 20 M1 fix (applied out of order after `0047` on databases that already have it; sqlx applies by version). The next free number becomes `0049`.

**Why this pair, and why it is M and not more:**
- F061 is the creator-facing half of F047: the platform promotes someone's work and today they never find out. It's small: one kind, one setting and a hook in one handler.
- F063 closes the last known global rowid in an API response. With the keyed encoding (§ 0.7) it's a boundary change in one handler plus a small new module, and it doesn't touch the feed statements. So the feed cost round's budgets can't move by more than the encoding's microseconds.
- Each is S, and they share only the migration file. Together they're one M round. The alternative pairing (F061 + F027 featured screenshots) would leave the rowid leak open, and F027 adds a new surface with its own design work. F063's risk was the feed budget, and this design removes that risk, so now is the cheapest time to do it.
- **Neither touches F060's areas** (`routes/games.rs`, `src/net/`, the player, examples). Part A is in `routes/home.rs`, `notifications.rs` and `routes/notifications.rs`. Part B is in `routes/feed.rs` and a new `feed_ids.rs`. `routes/mod.rs` is unchanged.

**Not folded in:**
- **Removing the legacy forms.** The F062 legacy notification ids and cursors and the F063 legacy feed cursor stay accepted. One later cleanup round removes all three: parser branches, plus `DROP TABLE feed_legacy_cursor`.
- **Notifications for other admin actions** (featured collections, moderation outcomes). `homePicked` is the first platform kind (§ 0.3). Others can follow the same pattern.
- **F027** (featured screenshots, S) is the next round.

## 0. Decisions (read first)
Tests assert the texts, formats, orders and statuses below verbatim. Texts use the ASCII apostrophe `'`. `★` is U+2605. UI files built here stay ASCII-only where they already are: build any other character with `String.fromCodePoint`. "O" is a game's owner, "A" the admin who saves the picks.

## Part A: F061 staff pick notifications

### 0.1 When a notification is written
- **Written by `PUT /api/admin/home-picks` only, after its transaction commits,** for each id in the new list that **was not in the saved list** that the same transaction read ("newly added"). Kept ids, reorders and moves never notify, and neither does a failed PUT (any 4xx).
- **Recipient:** the game's owner. **Skipped when the owner is the admin making the request:** picking your own game doesn't notify you.
- **Suppressed by** (the existing F018 checks inside the insert):
  - O's `homePicks` setting is off;
  - O muted the game (F018 game mute).
- **Not suppressed by blocks** between O and A, in either direction. See § 0.3 for why.
- **Once per game:** the kind uses `Dedupe::Group` with the group key `game:{gameId}` (`notifications::game_group`):
  - while any `homePicked` row for (O, game) is stored, read or unread, a new pick writes nothing;
  - a **withdrawn** one (§ 0.2) is **restored** instead. Like F018 pins, it keeps its `updatedAt`, so it doesn't jump to the top, but it counts as unread again;
  - after F007 retention prunes the old row, a later pick notifies again.
- **Best effort:** a failed write is logged (`tracing::warn!`) and never fails the PUT. The PUT's response is unchanged.

### 0.2 Withdrawal
- For each id in the saved list that's **not** in the new list ("removed"), the handler withdraws O's `homePicked` notification of that game (`notifications::withdraw_pool`, the F018 statement).
- **Unread** → every event is tombstoned. It's no longer listed or counted, and a re-pick restores it (§ 0.1).
- **Read** → unchanged. A read notification is never edited or removed.
- `[]` (clear all) withdraws every removed pick's notification.
- **Deleting the game** deletes its notification (the existing `game_id` cascade). **Unpublishing** hides it from everyone but the owner, as for every game kind (the F007 `VISIBLE` rule). O still sees it.

### 0.3 The first platform kind: no actor is stored
- `pickedBy` is visible to admins only (API § F047 "Privacy"), so the notification must not reveal the picker. That rules out naming A, and it also rules out storing A as the event's actor, because a stored actor would leak through side channels:
  - F042 blocks suppress notifications between blocked pairs. O could block an admin and see whether the next pick still notifies.
  - `blocks::PURGE_EVENTS_SQL` deletes a blocked user's events. O's staff pick notification would vanish when O blocks the picker.
  - Deleting A's account would cascade the event away, and with it the notification (the `notification_events_last_gone` trigger).
- **So the event's `actor_id` is the recipient (O).** `notify` / `notify_pool` skip `recipient == actor` for every kind **except** `homePicked`. The block check is then `blocked_either(O, O)`, which is false. A purge never matches, because the purge's actor is someone O blocked, never O. And A's account doesn't matter.
- **Response:** `actors: []`, `actorCount: 0`, `eventCount: 1`. The per-page actors and users batches skip `homePicked` rows, so the server never even reads O's own user row for them.

### 0.4 The notification (API § F061)
| Field | Value |
|---|---|
| `kind` | `"homePicked"` |
| `actors` / `actorCount` / `eventCount` | `[]` / `0` / `1` |
| `game` | the game (`NotificationGame`) |
| `path` | `/` (the home page, where the pick shows) |
| `commentId`, `threadId`, `excerpt`, `collection`, `screenshot`, `postId`, `mentionIn` | `null` |
| `ownsThread`, `creatorHeart` | `false` |
| `id`, `read`, `createdAt`, `updatedAt` | as every kind (F062 id) |

### 0.5 UI
- **Summary** (`notifications.ts`, `notificationParts`): `[title(game), text(" is a staff pick on the home page")]`, e.g. **Space Dodge** is a staff pick on the home page. A missing title falls back to `a game`, as everywhere: `a game is a staff pick on the home page`. The OS notification body is the same text.
- **Avatar slot** (`NotificationItem.tsx`): `homePicked` has no actors, so the slot shows the game's thumbnail instead. It's an `img.pf-notif__game-thumb`, 36 × 36, `alt=""`, `loading="lazy"`, resolved with `api.url`. Without a thumbnail it's a `span.pf-notif__game-thumb.pf-notif__game-thumb--empty` holding `★`. The avatars span keeps `aria-hidden="true"`.
- **Kind icon** in the meta row: `span.pf-notif__kind.pf-notif__kind--home-pick` with `★` (`aria-hidden="true"`), like the other kind icons.
- **No Mute action** on `/notifications` (`muteActionFor` returns `null`). The kind fires at most once per game, and the setting is the off switch. No other per-item control is added, which keeps the F056 rule.
- **Settings → Notifications:** a new switch after `collections`, labelled `My games picked for the home page`, with the hint `An admin features a game you made on the home page.` Key `homePicks`. It's hidden when the server's settings don't have the field (an older server).
- **Home picks page** (`homePicks.ts`): `HOME_PICKS_DESCRIPTION` becomes `Choose up to 4 games for the Featured block on the home page. Empty places show the top-rated games. Creators are notified when their game is added.`
- **Styles:** `.pf-notif__game-thumb` uses `--pf-radius-sm`, `object-fit: cover` and the avatar size; the `--empty` variant is centred, with the `surface-2` background token and `text-muted` colour. Only tokens, no raw hex (DESIGN § 2).

## Part B: F063 opaque feed ids

### 0.6 What changes for clients
- `FeedItem.id` becomes **40 lowercase hex characters** (`[0-9a-f]{40}`). It's deterministic: the same event has the same id for every viewer and on every request, as long as the server's secret is unchanged. It's opaque, and clients compare it for equality only.
- `nextCursor` is the same kind of token, for the page's last **row**. That's the last item's `id` when that row is listed, so the F002 rule "a cursor is a `FeedItem.id` from a previous page" still holds.
- The order (event id, newest first), `limit`, `kinds`, `reason`, `tag`, coalescing and every other field are unchanged.
- **No client break:** the shape is still `id: string`. Shipped web and desktop builds only send `nextCursor` back and dedupe by `id`.

### 0.7 The encoding: a keyed, authenticated encryption of the rowid, not a stored random id (decided)
**Why not the F062 approach.** F062 stored a random `public_id` per row with a unique index. For `activity_events` that would cost much more, and still be inexact:
1. **Write cost on hot paths.** Every event insert would add a random key to a unique index. F062's fan-out got about 4× slower from exactly this (24 → 95 ms per 500 rows). Here the writes sit on request paths: post create, publish and update, every score submission (a `personalBest` is deleted and re-inserted on each new best of the day), achievements, screenshots and collection edits.
2. **Coalescing deletes cursor rows.** Same-day coalescing deletes the old event and inserts a new one (`activity.rs`). A cursor that names a random id would then point at nothing. The fallback the ROADMAP sketched was "the stamp", but the feed is ordered by event id, not by `createdAt`, so that fallback is inexact.
3. **Statement churn.** Both feed statements would have to return `public_id`, or the handler would need a batch lookup, and the cursor would need a resolve probe. Each is a change to the statements whose plans and budgets the feed cost round just pinned.
4. **Migration size.** Rewriting the largest table, backfilling it and building another index, under the startup migration lock. `tag_activity` references it, so a rebuild would also have to rebuild that.

**The keyed encoding avoids all four.** The token is a deterministic, authenticated encryption of the 64-bit rowid, in the SIV style (a synthetic IV):
- `K = HMAC-SHA256(key = JWT_SECRET as UTF-8 bytes, msg = "pixelforge feed id v1")`, 32 bytes, derived from the secret the server already has (domain-separated, so it's independent of JWT signing and the F003 viewer hash);
- `m` = the event id as 8 bytes, big-endian (ids are ≥ 1);
- `tag = HMAC-SHA256(K, 0x01 ‖ m)[0..12]` (96 bits);
- `pad = HMAC-SHA256(K, 0x02 ‖ tag)[0..8]`;
- **token** = lowercase hex of `tag ‖ (m XOR pad)`: 20 bytes, 40 characters.
- **Decode:** exactly 40 characters of `[0-9a-f]` (uppercase is rejected), hex → `tag` (12 bytes) and `c` (8 bytes). Then `m = c XOR HMAC(K, 0x02 ‖ tag)[0..8]`. The token is accepted only if `HMAC(K, 0x01 ‖ m)[0..12]` equals `tag` (compared in constant time: OR-fold the XORed bytes) **and** `m`, as a signed i64, is ≥ 1.

**What this gives:**
- **Nothing to store or write,** and no migration of `activity_events`.
- **Byte-identical statements.** The decoded cursor is bound as `?2` exactly as today, and every plan and budget of the feed cost round holds by construction.
- **Exact paging even when the cursor's row was coalesced away.** The rowid is an exclusive bound whether or not its row still exists.
- **Confidentiality.** Without `K`, a token reveals nothing about the id, its order or the gaps between ids. Tags are a PRF of the id, and the pad a PRF of the tag. Two ids share a tag only with probability 2⁻⁹⁶ per pair.
- **Integrity.** A forged or edited token fails the tag check (2⁻⁹⁶), so it can't be used to probe arbitrary positions.
- **Cost.** 2 HMACs per item and 2 per cursor, about 1–2 µs each: under 0.3 ms per 50-item page. The cost test pins it (§ 6).

**Costs accepted, and why they're fine:**
- **Changing `JWT_SECRET` changes every feed id and invalidates outstanding feed cursors.** It already signs out every session, so a feed `Load more` from a page loaded before the change gets 400 once, and a reload fixes it. No client stores feed ids beyond the page in memory (§ 5).
- **With `JWT_SECRET` unset** (development), the secret is random per process, so feed ids change on restart, exactly like sessions.
- **Hand-written HMAC:** no new crates. `hmac` appears in `Cargo.lock` only as a dependency of sqlx's MySQL and Postgres backends, which aren't enabled, so it isn't built today. HMAC-SHA256 is about 20 lines over `sha2` (RFC 2104, already a direct dependency) and is pinned by the RFC 4231 test vectors (§ 6).

### 0.8 Legacy decimal cursors (transition, oracle-free)
- **Accepted, with a clamp.** A cursor that is 1–19 ASCII digits and parses to a positive `i64` (exactly today's rule) is a legacy cursor `N`. It's bound as `min(N, maxEventId + 1)`, where `maxEventId` is the highest event id issued before this migration ran (`feed_legacy_cursor`, read by primary key, only on this branch).
- **Why the clamp:** an unclamped legacy cursor would be an **oracle**. Binary-searching `cursor=N` would recover the rowid of any item in the viewer's feed, and with it platform volume, which is the leak F063 closes.
  - Every genuine legacy cursor came from a pre-deploy response, so `N ≤ maxEventId` and the clamp changes nothing for real clients.
  - Every event created after the migration has an id above `maxEventId` (AUTOINCREMENT: the migration reads `sqlite_sequence`), so a legacy cursor can't be used to place new events. It only reaches events that older servers already exposed as decimal ids.
- **Removal:** a later cleanup round deletes the branch and drops the table, together with the F062 legacy forms.

### 0.9 Validation
- The cursor is trimmed. Absent or blank → the first page.
- A valid 40-hex token, or a legacy decimal → as above.
- Anything else, including a token from another server key or with any character changed → **400 `bad_request` `cursor is invalid`** (`cursor::BAD_CURSOR`, the message of the other keyset lists; it was `cursor must be a positive integer`).

## 1. Goal and user stories
- **As a creator,** when the platform features my game on the home page, I hear about it, so I can share the moment and I'm encouraged to keep shipping.
- **As a creator who doesn't care,** I can turn it off (`homePicks`) or mute the game, and it never fires twice for the same game.
- **As an admin,** I know that adding a pick tells its creator (the page says so), and my identity as the picker stays private, as F047 promised.
- **As a player,** nothing in my feed's ids or paging tells me how active the rest of the platform is.
- **As a client developer,** nothing changes: `id` is still a string, and `nextCursor` still goes back verbatim.

## 2. UX notes
- The notification reads as news, not as an action by a person: there's no avatar and no name, just the game's own thumbnail and a star.
- Clicking it opens `/`, where the Featured block shows the game with its `Staff pick` badge (F047). If the game was removed from the picks after the creator read it, the home page simply doesn't show it any more. That's acceptable and matches how read notifications already age.
- The settings switch sits with the other "my games" switches (`collections`, `screenshots`).
- **Feed:** no visible change. Old tabs open across the deploy keep paging through `Load more` (§ 0.8).

## 3. Contract changes (summary; normative text lives in docs/)
- **API.md § F061 additions:** the `homePicked` kind and its fields, `NotificationSettings.homePicks` with its 422 message, the write, withdrawal and dedupe rules, and the reversal of the F047 sentence "Picking or unpicking writes no notification".
- **API.md § F063 additions:** the `FeedItem.id` and `nextCursor` format, determinism and key rotation, legacy cursors with the clamp, the new 400 message, and supersede notes for F002 and F059.
- **ARCHITECTURE.md § F061 + F063 additions:** migration `0047_f061_f063.sql` (verbatim), the platform-kind rule, the home-picks hook and its statement, `feed_ids.rs` (the construction, its API and test vectors), the legacy cap statement, plan and cost tests, UI modules, ownership.

## 4. Per-area tasks

### backend-dev (`backend/**`)
1. **Migration** `migrations/0047_f061_f063.sql`: copy ARCHITECTURE § F061 + F063 "Migration" verbatim. Never edit `0001`–`0046` or `0048`. `0041_f060.sql` may be absent: use `0047` anyway (sqlx applies by version, and gaps are fine).
2. **Part A, `src/notifications.rs`:**
   - `Kind::HomePicked` (`"homePicked"`, setting column `home_picks`), appended to `Kind::ALL` (13 kinds). Every exhaustive `match` gains the arm (`target_of` → `None`, `thread_id` → `None`, `path` → `"/"`).
   - `notify` and `notify_pool`: the early return becomes `if n.recipient_id == n.actor_id && n.kind != Kind::HomePicked`. Document the platform-kind rule (§ 0.3) on `Kind::HomePicked`.
   - The page builder: `homePicked` rows are left out of the actors batch (`actors_of`, and so the users batch). The item has `actors: []`, `actor_count: 0`, `event_count: 1` (§ 0.4).
   - `NotificationSettings.home_picks` (serde `homePicks`, default `true`), `load_settings`' column list, and the settings upsert.
   - Unit tests: `Kind::HomePicked.as_str()`, `setting_column()`, `parse("homePicked")`, `Kind::ALL.len() == 13`.
3. **Part A, `src/routes/notifications.rs`:** `put_settings` accepts `homePicks` (a non-boolean → 422 `validation` `homePicks must be a boolean`, the existing per-field pattern).
4. **Part A, `src/routes/home.rs` `admin_put_home_picks`:**
   - inside the transaction, after validation: `added` = new ids not in `saved` (new-list order), and `removed` = saved ids not in the new list (saved position order);
   - when either is non-empty, read their owners with `HOME_PICK_OWNERS_SQL` (ARCHITECTURE, verbatim) in the same transaction;
   - after `commit`, call `withdraw_pool(owner, Kind::HomePicked, &game_group(id))` for each removed id, then `notify_pool` for each added id whose owner isn't `admin.id` (§ 0.1; fields in ARCHITECTURE);
   - then `load_admin_picks`, as today. Nothing is written on any 4xx path.
5. **Part B, `src/feed_ids.rs`** (new; `pub mod feed_ids;` in `lib.rs`), per ARCHITECTURE "feed_ids.rs": `hmac_sha256`, `FeedIdKey::from_secret`, `encode`, `decode`, `FEED_ID_LEN = 40`, `FeedCursor`, `parse_feed_cursor`, and the unit tests in § 6.
6. **Part B, `src/routes/feed.rs`:**
   - `get_feed` builds `FeedIdKey::from_secret(&state.config.jwt_secret)` once per request.
   - The cursor goes through `parse_feed_cursor`. `Opaque(id)` → `Some(id)`. `Legacy(n)` → `Some(n.min(cap))` with `cap = maxEventId + 1` from `FEED_LEGACY_CAP_SQL` (a missing row → 400 `cursor is invalid`).
   - `FeedItem.id = key.encode(id)` at both item constructors. `next_cursor = key.encode(last row id)`.
   - Remove `parse_cursor` (or keep it private and unused only if a test needs it; say which in the hand-off).
   - **`FEED_SQL`, `feed_tags_sql`, `feed_tag_games_sql`, `feed_tag_arm`, `feed_tag_game_arm`, `merge_feed_rows`, `with_ids` and `feed_tag_rows` are not edited** (as of the review 20 M1 fix). The diff of `routes/feed.rs` touches only the cursor parse, the two `id:` fields, `next_cursor`, imports and doc comments. Say so in the hand-off, with the diff stat.
   - The `FeedItem.id` doc comment: "F063: 40 lowercase hex characters, the keyed encoding of the event id (`feed_ids`); never the rowid."
7. **Existing tests:** update every assertion that parses `FeedItem.id` or `nextCursor` as an integer, compares them numerically, or sends a made-up decimal cursor expecting a page. Expect: `tests/f002.rs` (paging test; the invalid-cursor list gains the new message), `f004`, `f015`, `f021`, `f030`, `f031`, `f036`, `f038`, `f040`, `f042`, `f046`, `f049`, `f053`, `f055`, `f059` and `review2` where they do.
   - Where a test needs the internal order, compare against the expected item sequence, or decode with `feed_ids::FeedIdKey::from_secret(<the test server's secret>)`.
   - Settings tests that compare a whole `NotificationSettings` object gain `"homePicks": true`.
   - **The feed plan tests (`review2` `n1_feed_plan_is_index_driven`, `f049` `f049_query_plans_with_statistics`, `f042`, `f059` `f059_query_plans_with_statistics`) and `f049` `feed_statement_equals_the_f046_statement` must pass with no edits.**
   - List every changed file and why in the hand-off. Never weaken an assertion.
8. **`backend/README.md`:** one line under the feed: "Feed ids and cursors are opaque 40-character tokens (a keyed encoding of the event id; they change if `JWT_SECRET` changes); legacy decimal cursors are accepted during a transition." Also one line under notifications for `homePicked`.
9. **New tests:** `tests/f061.rs`, `tests/f063.rs` and the ignored `tests/f063/cost.rs` (§ 6). Don't touch `routes/games.rs`, `src/net/` or anything F060 owns.

**Acceptance:** from `backend/`, chained with `&&`:
1. `CARGO_INCREMENTAL=0 cargo test -j 2` (every suite);
2. `cargo clippy --all-targets -- -D warnings`;
3. `cargo fmt --check`;
4. `cargo test --release --test f063 -- --ignored --nocapture f063_cost`;
5. `cargo test --release --test f049 -- --ignored --nocapture f049_cost`;
6. `cargo test --release --test f059 -- --ignored --nocapture f059_cost`.

Put the § 6 cost table (baseline and after) in the hand-off. No new crates.

### frontend-dev (`packages/ui/**`, `apps/web/**`)
1. **`api/types.ts`:**
   - `NotificationKind` gains `"homePicked"`;
   - `NotificationSettings.homePicks?: boolean`, with the comment "F061: "homePicked" kind. Older servers omit it: hide the switch.";
   - the `FeedItem.id` comment becomes "opaque; 40 lowercase hex characters since F063 (older servers: a decimal string). Equality only; never parse or sort it.". The same note goes on `FeedPage.nextCursor`.
2. **`notifications.ts`:** `NOTIFICATION_KINDS` gains `"homePicked"`. `notificationParts` gets the `homePicked` case (§ 0.5). `muteActionFor` returns `null` for it (the `default` branch already does: add a test). `osNotificationText` needs no change.
3. **`components/NotificationItem.tsx`:** the avatar slot and the kind icon (§ 0.5). Build `★` with `String.fromCodePoint(0x2605)` in a module constant. Keep the single-link structure and every existing class.
4. **`components/NotificationSettings.tsx`:** the `homePicks` entry in `NOTIFICATION_SETTING_FIELDS`, right after `collections`. Update the order comment.
5. **`homePicks.ts`:** `HOME_PICKS_DESCRIPTION` (§ 0.5). Update any test that asserts the old text.
6. **`styles.css`:** `.pf-notif__game-thumb`, `.pf-notif__game-thumb--empty`, `.pf-notif__kind--home-pick` (tokens only).
7. **Feed (Part B):** no code change. `FeedPage.tsx` already dedupes by `id` and sends `nextCursor` back verbatim. Add the regression tests in § 6.
8. **Exports** (`index.ts`): nothing new is required. The desktop test gates on `NOTIFICATION_KINDS.includes("homePicked")` (already exported).
9. **Tests** (§ 6). Don't weaken any F007/F018/F021/F024/F046/F047/F059 assertion.

**Acceptance** (from the repo root, chained with `&&`): `npm test -w @webgame/ui && npm run typecheck -w @webgame/ui && npm run build:ui && npm run build:web && npm test -w @webgame/desktop`.

### desktop-dev (`apps/desktop/**`)
Runs after frontend-dev, because the test needs the built `@webgame/ui`. No source or capability changes. The Rust side (`show_os_notification`) receives only a title and a body.
1. **`src/__tests__/f061.desktop.test.tsx`** (new; `describe.skipIf(!ui.NOTIFICATION_KINDS.includes("homePicked"))`). Follow `f058.desktop.test.tsx`: the real `App`, the hash router, `SERVER_STORAGE_KEY` = `http://192.168.1.5:8080`, mocked `fetch` and Tauri, signed in as `mia`.
   - **Staff pick:** the bell panel lists a mocked `homePicked` item (`actors: []`, `actorCount: 0`, `game.title: "Space Dodge"`, `path: "/"`). Its text is `Space Dodge is a staff pick on the home page`, and it shows `img.pf-notif__game-thumb` with `src` starting `http://192.168.1.5:8080/`. Activating it navigates to `#/`.
   - With OS notifications enabled, a new `homePicked` item produces `show_os_notification` with the body `Space Dodge is a staff pick on the home page`.
   - **Settings:** on `#/settings`, the switch `My games picked for the home page` is present when the mocked settings have `homePicks`. Toggling it sends `PUT http://192.168.1.5:8080/api/notifications/settings` with `{"homePicks":false}`. It's absent when the mock omits the field.
   - **Opaque feed ids:** on `#/feed`, a mocked page with items `id: "0123456789abcdef0123456789abcdef01234567"` and `"89abcdef0123456789abcdef0123456789abcdef"` and that `nextCursor`. `Load more` requests `GET http://192.168.1.5:8080/api/feed?…cursor=89abcdef0123456789abcdef0123456789abcdef…` (the token verbatim), and an overlapping item with the same id is shown once.
2. **`README.md`:** no change.

**Acceptance:** `npm run build -w @webgame/desktop && npm test -w @webgame/desktop`.

### engine-dev
None. Not dispatched.

### Docs (project-manager, after the round)
- README "Features": the notifications bullet gains "staff picks of your games".
- DESIGN.md:
  - § 4 notification rows note the game-thumbnail avatar slot for actorless kinds;
  - § 7 gains the desktop selectors `img.pf-notif__game-thumb` and `.pf-notif__kind--home-pick`.
- ROADMAP: F061 and F063 → shipped, with the cost table's headline numbers.

### Sequencing
- backend-dev and frontend-dev run in parallel. The frontend works against the contract and needs no backend build. desktop-dev runs after frontend-dev.
- Inside the backend, Part A and Part B share only the migration file. Write the migration first.
- **F060 overlap:** none (see "Why this pair"). If F060 merges first with `0041`, nothing changes.

## 5. Edge cases and security
**Part A:**
- **Picker privacy:** no response field, event row or side channel (blocks, purges, account deletion) depends on A (§ 0.3). The test scans the JSON for A's id and username.
- **Admin picks their own game:** no notification (§ 0.1).
- **Concurrent PUTs:** they serialise (`BEGIN IMMEDIATE`). Each computes `added` and `removed` against the list its own transaction read, so notifications follow the actual transitions. An add/remove/add sequence gives notify, withdraw, restore.
- **A kept pick of an unpublished game** isn't newly added, so it doesn't notify. A new id must be a published game (F047), so new picks are always published at the time.
- **The owner deleted the game in between:** the owners read returns no row for it, so nothing is notified. The pick itself cascaded away.
- **The owner's account was deleted:** the game is gone with it.
- **Old clients:** they ignore the unknown kind in the list (F007 rule). Their bell's unread count includes it until it's read elsewhere or marked read by `Mark all read`. That's the accepted behaviour for every new kind since F018.
- **Retention:** after the row is pruned, a later re-pick notifies again. That's intended ("once" means once per stored notification).

**Part B:**
- **No oracle:** opaque cursors decrypt only under the server key. Forged or edited ones get 400 without a lookup. Legacy cursors are clamped to events that were already public as decimals (§ 0.8).
- **Equal-time rejection:** decode does the same work (two HMACs) for every well-formed 40-hex input, and compares tags in constant time. Malformed input is rejected by length and charset first. Neither reveals anything about valid ids.
- **Cross-user use:** a token is the same for every viewer. Using someone else's cursor only sets the position in your own feed, as before.
- **Deleted or coalesced cursor rows:** exact (§ 0.7, point 2).
- **Key rotation and dev restarts:** § 0.7. The client shows its existing `Load more` error, and a reload recovers.
- **Clients and caches:** no client persists feed ids. `FeedPage` state is in memory, and the desktop app stores no feed data.
- **Injection:** the cursor is bound as an integer, and nothing is spliced.
- **Cost:** the statements are unchanged (plan tests unedited). The encoding is measured (§ 6).

## 6. Test expectations

### Backend: `tests/f061.rs`
- **Write:** A adds O's game G → O has exactly one `homePicked`:
  - `id` matches `^[0-9a-f]{24}$`;
  - `game.id == G`, `path == "/"`, `actors == []`, `actorCount == 0`, `eventCount == 1`;
  - every other nullable field is `null`;
  - the unread count goes up by 1.
- **No repeat:**
  - re-saving the same list, moving G to another place, or adding other games beside it → still one notification, same `id`, same `updatedAt`;
  - after O reads it, removing and re-adding G → no new notification (unread stays 0).
- **Withdraw and restore:**
  - removing G while unread → not listed and not counted;
  - re-adding → listed again with the **same** `id` and `updatedAt`, and unread.
- **Clear:** `[]` withdraws every unread `homePicked` of the removed games.
- **Suppression:**
  - `homePicks: false` → none, and turning it back on doesn't backfill;
  - a game mute of G → none;
  - A picking A's own game → none.
- **Not affected by A:**
  - O blocked A, or A blocked O, before the pick → O is still notified;
  - blocking afterwards doesn't remove it;
  - deleting A's account afterwards doesn't remove it;
  - the serialized notification JSON contains neither A's id nor A's username.
- **Many:** 4 new picks of 4 owners → 4 notifications, one each. A 422 PUT (duplicate, 5 ids, unpublished new id) → none.
- **Visibility:** after unpublishing G, O still sees it (the `VISIBLE` owner rule). Deleting G removes it.
- **Settings:**
  - `GET` has `homePicks: true` by default;
  - `PUT {"homePicks": false}` → `false`;
  - `PUT {"homePicks": "no"}` → 422 `homePicks must be a boolean`.
- **Plan test** `f061_query_plans_with_statistics` (populate, `analyze_full`, real binds): `HOME_PICK_OWNERS_SQL` → `SEARCH g USING INDEX sqlite_autoindex_games_1 (id=?)` (or `COVERING INDEX`), and no `SCAN games`.

### Backend: `tests/f063.rs` (plus the unit tests in `feed_ids.rs`)
- **Unit (`feed_ids.rs`):**
  - `hmac_sha256` matches RFC 4231 test cases 1, 2 and 6 (6 is a 131-byte key, longer than the block);
  - round trip for ids `1`, `2`, `2^31`, `2^53 + 1`, `i64::MAX`;
  - 100,000 consecutive ids give 100,000 distinct tokens, and distinct 24-hex tag prefixes;
  - every token is 40 characters of `[0-9a-f]`;
  - for one token, all 40 × 15 single-character substitutions fail `decode`;
  - uppercase, 39 or 41 characters, non-hex and non-ASCII input fail;
  - a token from `from_secret("a")` fails under `from_secret("b")`;
  - an encoding of `m = 0` or of a negative `m`, built by hand with the same key, fails;
  - `parse_feed_cursor`: blank → `None`, a token → `Opaque`, `"42"` → `Legacy(42)`, and `"0"`, `"-5"`, `"abc"`, 20 digits → `Err` with `cursor is invalid`.
- **Format and stability:**
  - every `FeedItem.id` matches `^[0-9a-f]{40}$`;
  - two requests, and two viewers who both see an event, get the same `id` for it;
  - `nextCursor` equals the last item's `id` when the last row is listed;
  - no response contains the decimal event id (compare with the DB rowids).
- **Paging:** the existing `f059` `paging_is_exact_against_a_brute_force_reference` and the `f002` paging test pass through opaque cursors. Coalescing: page 1 ends on a `personalBest`; the same user sets a new best the same day (old row deleted, new one inserted at the top); page 2 from page 1's cursor equals the brute-force reference, with nothing skipped or repeated.
- **Legacy cursors:**
  - with `feed_legacy_cursor.max_event_id` set to the id of an event in the middle of the viewer's feed, `cursor=<that id>` returns the items strictly older than it, with ids in the new form;
  - `cursor=9223372036854775807` returns the items with ids ≤ `max_event_id` only, and never an event created after it;
  - with `max_event_id = 0`, any legacy cursor returns an empty page.
- **Errors:** a tampered token, a token from a server with another `JWT_SECRET`, uppercase hex, `0`, `-5` and `abc` → 400 `bad_request` `cursor is invalid`.
- **Key:** two servers with the same `JWT_SECRET` on the same database give the same ids. A server with another secret gives different ids, and rejects the first server's cursor.
- **Statements unchanged:** a unit test in `routes/feed.rs` asserts that `FEED_SQL`, `feed_tags_sql(1)`, `(8)` and `(50)`, and `feed_tag_games_sql(1)`, `(8)` and `(50)` equal their text after the review 20 M1 fix (migration `0048_tag_activity_kind.sql`; `FEED_SQL` and `feed_tags_sql` are byte-identical to `9ecfef2`, and `feed_tag_games_sql` is new). Record a SHA-256 of each from the unmodified file before editing, and assert it. The four feed plan tests pass unedited (§ 4, task 7).
- **Legacy cap plan:** `FEED_LEGACY_CAP_SQL` → `SEARCH feed_legacy_cursor USING INTEGER PRIMARY KEY (rowid=?)`.

### Cost (`tests/f063/cost.rs`, `#[ignore]`, release, the F049 method, medians)
| Row | Budget (absolute) |
|---|---|
| `feed_ids` encode + decode, 100,000 pairs (one key) | ≤ 400 ms (4 µs per pair) |
| `FeedIdKey::from_secret`, 10,000 times | ≤ 100 ms |
| `f049_cost` feed limit 50 (re-run, budget unchanged) | ≤ 15 ms |
| `f059_cost` feed limit 50, mia, no followed tags (unchanged) | ≤ 15 ms |
| `f059_cost` `feed_tags_sql(50)` (unchanged) | ≤ 8 ms |
| `f059_cost` feed limit 50, mia, 50 followed tags (unchanged) | ≤ 32 ms |
| `f059_cost` feed limit 20, tia, cursor 10,000 deep (now an opaque cursor; unchanged) | ≤ 15 ms |

- **Also re-run (review 20 M1 rows, budgets unchanged):** `f059_cost` `feed_tag_games_sql(50)` and the two `kinds=gamePublished,gameUpdated` (Games tab) rows.
- **No slower rule:** in the hand-off, report baseline (`main` with the review 20 M1 fix, from `git archive`) and after medians, from the same session, for the five feed rows. Each after median must be within **+1.0 ms or +15%, whichever is larger,** of its baseline.
- The `f059_cost` deep-cursor row binds a decimal event id today. Convert it to `key.encode(id)` through the HTTP path, or call the statement with the decoded id, and say which.

### Frontend (vitest, `packages/ui/src/__tests__/`)
- **`notifications.f061.test.ts`:**
  - `notificationText` of a `homePicked` item with `game.title: "Space Dodge"` is `Space Dodge is a staff pick on the home page`; with `game: null` it's `a game is a staff pick on the home page`;
  - `osNotificationText` is the same;
  - `isKnownNotification` accepts the kind with `actors: []`;
  - `muteActionFor` returns `null`;
  - an older client's list (a copy of `NOTIFICATION_KINDS` without the kind) ignores it.
- **`NotificationItem.f061.test.tsx`:**
  - the thumbnail `img.pf-notif__game-thumb` has `alt=""`, and its `src` is `api.url(thumbnailUrl)`;
  - without a thumbnail, `.pf-notif__game-thumb--empty` contains `★`;
  - `.pf-notif__kind--home-pick` contains `★` and is `aria-hidden`;
  - there are no avatars and no `<strong>` name;
  - the row has one link, to `/`;
  - on `/notifications` (`showMute`) there's no mute button.
- **`NotificationSettings.f061.test.tsx`:** the switch label and hint verbatim, placed right after `My games added to collections`; a toggle sends `{ homePicks: false }`; it's absent when the server omits the field.
- **`HomePicksPage`:** the description verbatim.
- **`FeedPage.f063.test.tsx`:**
  - 40-hex ids render and key the list;
  - `Load more` passes `nextCursor` verbatim to `getFeed`;
  - an overlapping item (same id) on the next page is shown once;
  - a mixed old-format page (decimal ids) followed by a new-format page shows both, without errors;
  - a 400 on `Load more` shows the existing `moreError` state.
- **Source rule:** a test asserts that `NotificationItem.tsx`'s new code adds no non-ASCII literal (the star comes from `String.fromCodePoint`). Follow the existing design tests' pattern.

### Desktop
`f061.desktop.test.tsx` (§ 4).

### Manual end to end
1. As an admin, add a game owned by another user to the home picks. Sign in as the owner: the bell shows `{title} is a staff pick on the home page` with the game's thumbnail. Clicking it opens `/`, where the game shows a `Staff pick` badge.
2. Reorder the picks: nothing new. Remove the game before the owner opens the bell: the item disappears. Re-add it: it's back.
3. Turn off `My games picked for the home page` and pick another of their games: nothing.
4. Open `/feed`, scroll and press `Load more` a few times: ids in DevTools are 40-hex, and the paging is seamless. Edit a `cursor=` by one character: 400.
