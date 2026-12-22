# F060 — Online multiplayer (co-op and PvP)

Status: **in progress** (2026-12-22, requested by the user). Size: L, split into one platform round (engine + backend + frontend + desktop) and two example games built against it in the same round.

## Goal
Games built with Pixelforge can play online with friends: create a room, share a code or an invite link, or quick-match into an open room. The platform is a **relay**: it does not run game code. One peer (the *host*) is normally authoritative, and the engine gives every game the same small API.

Two new example games show it off:
- **Volt Arena** (`examples/volt-arena`): top-down arena shooter, online PvP for 2–4 players, plus an offline mode against bots.
- **Lantern Link** (`examples/lantern-link`): co-op puzzle platformer for 1–4 players: pressure plates, doors, and standing on each other's heads. It can also be played solo offline.

## Security model (unchanged principle)
The game still runs in `sandbox="allow-scripts allow-pointer-lock"` with an opaque origin. **The iframe never opens a socket and never sees a token.** The parent (`GamePlayer`) owns the WebSocket, authenticates it with a single-use ticket, and relays JSON messages both ways with `postMessage`. The `/play/*` CSP is unchanged (`connect-src` stays as it is).

What crosses into the iframe: room code, flags, small integer **peer ids**, sanitised **display names**, and game payloads sent by other peers. User ids, usernames (unless used as the display-name fallback), avatars and tokens never do.

## `multiplayer` in game.json (optional, strict)
```json
"multiplayer": { "mode": "coop", "minPlayers": 1, "maxPlayers": 4 }
```
- `mode`: `"coop"` or `"pvp"` (required inside the block).
- `maxPlayers`: integer 2–8 (required).
- `minPlayers`: integer 1–`maxPlayers`, default 1. Informational: the server does not enforce it; games decide when to start.
- Unknown keys inside the block are ignored. If the block is present but invalid (not an object, wrong types, out of range) → 422 `validation` on upload or bundle replace, with a message naming the key.
- Stored per game, and updated by a bundle replace (like `leaderboard`). Exposed on `Game` as `multiplayer: { mode, minPlayers, maxPlayers } | null`.
- A game without the block cannot get net tickets (`409 conflict`, message `multiplayer not enabled`), and the parent reports `unavailable`/`unsupported` to it.
- `scripts/pack-examples.mjs` validates the block with the same rules.

## Backend

### Migration
`backend/migrations/0041_f060.sql`:
```sql
ALTER TABLE games ADD COLUMN mp_mode TEXT CHECK (mp_mode IN ('coop','pvp'));  -- NULL = no multiplayer
ALTER TABLE games ADD COLUMN mp_min INTEGER;
ALTER TABLE games ADD COLUMN mp_max INTEGER;
```
(F054 moves to `0042_f054.sql`; the next free number becomes `0043`.)

### Endpoints
- `POST /api/games/{id}/net/ticket` (auth required) → `200 { "ticket": "<opaque, 32+ url-safe chars>", "expiresAt": "<RFC3339>" }`.
  - The game must be visible to the caller under the same rule as `/play/{id}` (published, or owner, or admin), else 404. Without a `multiplayer` block → 409.
  - The ticket is single-use, bound to (user, game), valid for 30 s, kept in memory.
  - Rate limit: new `Limit::NetTicket`, 30 per minute per user → 429.
- `GET /api/games/{id}/net?ticket=<ticket>` → WebSocket upgrade (axum `ws` feature).
  - A missing, expired, used, or wrong-game ticket → `401` before the upgrade.
  - Text frames only, JSON, at most **8 KiB** per frame. Binary frames, oversized frames or non-JSON → `error/invalid` (a frame over 8 KiB closes the socket with close code 1009).
  - The server also sends WebSocket pings every 20 s and closes a socket that has sent nothing (no frames, no pongs) for 60 s.
- The web dev server proxies `/api` with `ws: true`. When the backend serves the SPA itself, nothing changes (same origin).

### Limits (server-side, in memory)
| Limit | Value | When exceeded |
|---|---|---|
| Sockets per user | 4 | `error/too_many_connections`, then close |
| Sockets in total | 5000 | `error/server_full`, then close |
| Rooms in total | 2000 | `create`/`quick` → `error/server_full` |
| `send` rate per socket | token bucket: 60/s, burst 120 | message dropped; `error/rate_limited` at most once per second |
| `d` payload | serialised ≤ 4096 bytes | `error/too_large` |
| Room ops (`create`/`join`/`quick`) | 10 per 10 s per socket | `error/rate_limited` |

`ping` frames don't count toward the `send` bucket.

### Rooms
- Kept in memory, scoped to one game id. A socket is in at most one room.
- **Code**: 6 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, unique among live rooms. Joining accepts any case and trims surrounding whitespace.
- `maxPlayers` is copied from the game when the room is created.
- **Peer ids**: integers from 1, assigned in join order, never reused within a room.
- **Names**: the user's `displayName`, or `username` if that's empty. Control and bidi characters are stripped, the result is trimmed, then cut to 32 code points. The same user may join the same room from two sockets (handy for testing).
- **Host**: the creator. When the host leaves, the remaining peer with the lowest id becomes host and everyone gets `host`. An empty room is deleted immediately.
- **Public rooms** take part in quick match; rooms from `create` are private unless `public: true`. `quick` joins the oldest public, unlocked, non-full room of the game that has no block relation (either direction, F042) with the joiner's user; otherwise it creates a new public room.
- **Locked rooms** refuse `join` and `quick` (`error/locked`). Only the host may lock, unlock, or kick.

### Wire protocol (parent ↔ server), JSON objects with a `t` field
Client → server:
| Message | Meaning |
|---|---|
| `{ "t":"create", "public"?: bool, "req"?: string }` | create a room and join it as host |
| `{ "t":"join", "code": string, "req"?: string }` | join by code |
| `{ "t":"quick", "req"?: string }` | quick match |
| `{ "t":"leave" }` | leave the current room |
| `{ "t":"send", "d": any, "to"?: number }` | relay `d` to one peer (`to`), or to every *other* peer |
| `{ "t":"lock", "locked": bool }` | host only |
| `{ "t":"kick", "peer": number }` | host only; not yourself |
| `{ "t":"ping", "n": number }` | answered with `pong` |

`req` is an optional string of 1–64 characters, echoed on the matching `joined` or `error`.

Server → client:
| Message | Meaning |
|---|---|
| `{ "t":"joined", "req"?, "room": { "code", "public", "locked", "maxPlayers", "host": peer, "you": peer, "peers": [{ "peer", "name" }] } }` | you are in a room (`peers` includes you, in id order) |
| `{ "t":"peer-join", "peer": { "peer", "name" } }` | someone joined |
| `{ "t":"peer-leave", "peer": number, "reason": "left"\|"disconnected"\|"kicked" }` | someone left |
| `{ "t":"host", "peer": number }` | host changed |
| `{ "t":"locked", "locked": bool }` | lock changed (sent to everyone, the host included) |
| `{ "t":"msg", "from": number, "d": any }` | a relayed payload |
| `{ "t":"left", "reason": "left"\|"kicked" }` | you are no longer in a room |
| `{ "t":"error", "code": string, "req"? }` | see the codes below |
| `{ "t":"pong", "n": number }` | |

Error codes: `not_found`, `full`, `locked`, `in_room`, `not_in_room`, `not_host`, `bad_peer`, `too_large`, `rate_limited`, `invalid`, `server_full`, `too_many_connections`.

Messages from one peer arrive in the order it sent them (one TCP stream through the relay). A `send` with an unknown `to` → `error/bad_peer`.

## Game ↔ parent (postMessage)
- Game → parent: `{ type: "webgame:net-send", msg }`, where `msg` is one wire client message, or the parent-local `{ t: "connect" }` / `{ t: "disconnect" }`.
- Parent → game: `{ type: "webgame:net-recv", msg }`, where `msg` is one wire server message, or parent-local:
  - `{ t: "status", status: "idle"|"connecting"|"online"|"offline"|"unavailable", reason?: string }`
  - `{ t: "invite", code: string }`

### Parent behaviour (GamePlayer on /play/{id})
- After `webgame:ready`, it sends one `status`:
  - `unavailable` with reason `signin` (signed out), or `unsupported` (the game has no `multiplayer`);
  - otherwise `idle`.
  - Then, if the page URL has `?room=CODE` (6 valid characters), it sends `{ t: "invite", code }`.
- The socket opens lazily on the first `net-send` (any `t` except `disconnect`):
  - status `connecting`, then ticket, then WebSocket, then status `online`;
  - messages that arrive while connecting are queued (at most 16; extras dropped) and flushed in order;
  - a failed ticket or socket → status `offline`, reason `failed`.
- `{ t: "connect" }` only opens the socket. `{ t: "disconnect" }` closes it, then status `idle`.
- It validates every game message before forwarding:
  - `t` is in the client table;
  - fields have the right types;
  - the serialised `msg` is ≤ 6 KiB.
  - Anything else is dropped silently.
- It forwards every server message to the game unchanged, as `net-recv`, and also uses `joined`, `peer-join`, `peer-leave`, `host`, `locked` and `left` to keep its own room view for the chip below.
- A socket close → status `offline`, with reason `disconnected`, or the error code if an `error` came just before the close (`server_full`, `too_many_connections`). The game also gets `{ t: "left", reason: "disconnected" }` if it was in a room.
- When the player unmounts, the socket closes.
- **Net chip** in the player toolbar, while in a room: `Online · Room ABC234 · 2/4`, with a **Copy invite link** button. The link is the game page URL with `?room=ABC234`; in the desktop app it's the web origin URL when known, otherwise just the code. Copying shows the existing toast `Invite link copied`. The chip is hidden when not in a room.
- **Game page and cards**: a badge `Online co-op · 1–4` or `Online PvP · 2–4` when `game.multiplayer` is set.

### Studio preview (/play/studio)
Always `unavailable`, reason `studio`. It never opens a socket. The Studio keeps a `multiplayer` block in game.json as is.

## Engine API: `engine.net`
```ts
type NetStatus = 'idle' | 'connecting' | 'online' | 'offline' | 'unavailable';
interface NetPlayer { peer: number; name: string; isMe: boolean; isHost: boolean }
interface NetRoom { code: string; public: boolean; locked: boolean; maxPlayers: number; players: NetPlayer[] }

engine.net.status: NetStatus;              // 'unavailable' immediately when standalone (no parent)
engine.net.reason: string | null;          // 'signin' | 'unsupported' | 'studio' | 'standalone' | 'failed' | 'disconnected' | server error code
engine.net.available: boolean;             // status !== 'unavailable'
engine.net.room: NetRoom | null;
engine.net.me: number | null;              // my peer id in the room
engine.net.host: number | null;
engine.net.isHost: boolean;
engine.net.players: NetPlayer[];           // [] when not in a room; id order
engine.net.invite: string | null;          // code from an invite link (set once; the game decides whether to join)
engine.net.rtt: number | null;             // ms, smoothed, from pings every 2 s while online
engine.net.lastError: string | null;

engine.net.connect(): void;
engine.net.disconnect(): void;
engine.net.createRoom(opts?: { public?: boolean }): Promise<NetRoom | null>;
engine.net.joinRoom(code: string): Promise<NetRoom | null>;
engine.net.quickMatch(): Promise<NetRoom | null>;
engine.net.leave(): void;
engine.net.send(data: unknown, to?: number): boolean;   // false if not in a room, not JSON-serialisable, or > 4096 bytes serialised
engine.net.lock(locked: boolean): void;                 // host only (no-op otherwise)
engine.net.kick(peer: number): void;                    // host only
engine.net.on(event, cb): () => void;                   // returns an unsubscribe function
// events:
//   'message' (from: number, data: unknown)
//   'join'    (player: NetPlayer)
//   'leave'   (player: NetPlayer, reason: string)
//   'host'    (peer: number)
//   'room'    (room: NetRoom | null)        // any change to engine.net.room (joined, left, lock, players)
//   'status'  (status: NetStatus, reason: string | null)
//   'left'    (reason: string)              // 'left' | 'kicked' | 'disconnected'
//   'error'   (code: string)
//   'invite'  (code: string)
```
- **Delivery**: incoming messages are queued and dispatched at the **start of the next frame, before the first fixed `update` step**. Event handlers can therefore change game state safely. State fields (`room`, `players`, ...) change at dispatch time, not on arrival.
- **Room ops**:
  - One room op (`createRoom`, `joinRoom`, `quickMatch`) may be pending at a time; a second call resolves `null` with `lastError = 'busy'`.
  - They auto-connect.
  - They resolve with the room on the matching `joined` (by `req`), or `null` on:
    - a matching `error` (`lastError` = the code);
    - a 10 s timeout (`timeout`);
    - status `offline`/`unavailable`;
    - `in_room` (call `leave()` first);
    - engine destroy.
- `joinRoom` uppercases and trims the code, and resolves `null` with `lastError = 'invalid'` locally if it isn't 6 valid characters.
- **Pings**: every 2 s while `online`, on a timer (not the frame loop); `rtt` is an exponential moving average (α 0.25).
- **`destroy()`**: sends `disconnect`, clears handlers, and resolves pending ops `null`.
- Exported helper: `engine.NetInterpolator` (also a named export), a small snapshot buffer for remote entities:
  - `push(time, state)`
  - `sample(renderTime)` linearly interpolates numeric fields of the two snapshots around `renderTime`; the rest come from the newer one.
  - Clamps to the newest snapshot when ahead (no extrapolation beyond 100 ms). Keeps at most 32 snapshots.
  - The usual `renderTime` is `engine.time - 0.1`.
- Documented in `packages/engine/README.md` (Netcode section) with a recommended pattern: host-authoritative, input/position at 20 Hz, snapshots at 20 Hz, 100 ms interpolation delay.

## UI copy
- Status chip: `Online · Room {code} · {n}/{max}`
- Button: `Copy invite link`
- Toast: `Invite link copied`
- Badges: `Online co-op · {min}–{max}`, `Online PvP · {min}–{max}`. When min = max, one number.

## Example games (engine-dev)
Both are original games, not copies. Both use only `engine.*`; procedural art drawn to canvases at load is fine, as in the other examples. Both need `actions` and `controls`, a lobby built with `engine.ui`, keyboard + gamepad + touch, and must work at `engine.net.status === 'unavailable'` (an offline mode, with the reason shown: `Sign in to play online`, `Online play isn't available in the Studio preview`, and so on).

Lobby, the same shape in both:
- **Quick match**, **Create room**, **Join with code** (an `engine.ui` text field, 6 characters), **Play offline**.
- In a room: the code, the player list (with host and your own marker), `Ready`/`Start` (the host starts once `minPlayers` are in), and `Leave`.
- An invite code from `engine.net.invite` pre-fills Join and offers a one-click `Join {code}`.

### Volt Arena (`examples/volt-arena`): PvP
- `multiplayer: { "mode": "pvp", "minPlayers": 2, "maxPlayers": 4 }`, a resolution like 640×360.
- Top-down twin-stick arena: move (WASD / left stick), aim (mouse / right stick), fire, and a dash with a cooldown. Walls and cover in a tile arena, pickups (shield, rapid fire), and spawn protection.
- First to 10 eliminations, or the most after 3 minutes, wins. A scoreboard, then back to the room lobby for a rematch.
- **Netcode**:
  - The host is authoritative for bullets, hits, health, pickups, scores and the round timer.
  - Each client simulates its own movement locally (instant response) and sends `{ input, pos, aim, fire }` at 20 Hz.
  - The host clamps implausible positions (max speed × elapsed + tolerance) and broadcasts snapshots at 20 Hz.
  - Remote players are drawn through `NetInterpolator`.
  - Host migration: the new host keeps the last snapshot and carries on.
  - The host locks the room when a match starts and unlocks it at the scoreboard.
- **Offline**: 1–3 simple bots (wander, chase line of sight, shoot with a reaction delay).
- `leaderboard` (eliminations in a match) and 3 achievements.

### Lantern Link (`examples/lantern-link`): co-op
- `multiplayer: { "mode": "coop", "minPlayers": 1, "maxPlayers": 4 }`, a resolution like 480×270, tile platformer.
- At least 4 short levels. Each needs cooperation that scales with the player count:
  - pressure plates that hold doors open only while someone stands on them;
  - players can stand on each other's heads to reach ledges;
  - a lantern that one player carries lights dark areas;
  - every player must reach the exit door.
  - With 1 player, the puzzles have a solo alternative (a crate that can be pushed onto a plate), so solo and offline stay completable.
- **Netcode**:
  - Each client is authoritative for its own character (position, velocity, facing, carrying) and sends it at 20 Hz.
  - The host is authoritative for the shared world (plates, doors, crates, the lantern holder, collected gems, level progress and transitions) and broadcasts world state at 10 Hz plus events (`level`, `gem`).
  - Peers interpolate other characters, and the local physics treats other players' interpolated boxes as solid tops (for head-standing).
  - A late joiner gets the full world state from the host on `join`.
- Shared gem count, a level timer, `leaderboard` (best total time, format `time`, order `asc`), and 3 achievements.

## Tests and acceptance
- **Engine**: unit tests with a fake poster/parent for:
  - status handling, standalone `unavailable`;
  - op/`req` correlation, the timeout, `busy`;
  - `send` size and serialisation rules;
  - queued dispatch before update;
  - players/host updates, host migration, `left`/offline cleanup;
  - `NetInterpolator`.
  - `npm run build:engine` and `npm test -w @webgame/engine` pass.
- **Backend**:
  - the room hub as a unit-testable module (no sockets): create/join/quick/leave, codes, the peer id order, host migration, lock/kick, full, the block-aware quick match, rate limits, size limit, empty-room deletion;
  - ticket tests (single use, expiry, wrong game, visibility, 409 without multiplayer, rate limit);
  - manifest validation tests;
  - one real WebSocket integration test (two clients relay a message).
  - `cargo test` passes.
- **UI**: GamePlayer tests with a fake WebSocket and a fake ticket API:
  - status on ready (signed out / unsupported / idle);
  - invite from `?room=`;
  - lazy connect + queue flush;
  - validation drops bad messages;
  - forward both ways;
  - close → offline + left;
  - unmount closes;
  - the chip and copy link;
  - the Studio preview `unavailable`.
  - Badges.
  - `npm run build` and `npm test -w @webgame/ui` pass.
- **Desktop**: CSP `connect-src` allows `ws:`/`wss:` to the configured API origin, and its tests pass.
- **Examples**: `npm run examples` packs both new zips. The games boot (no console errors) standalone in the engine playground, in offline mode.
