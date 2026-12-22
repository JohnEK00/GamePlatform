# Pixelforge Arcade (WebGameApp)

A full-stack platform for making, uploading and playing browser games. It has five parts:
- **Pixelforge**, a custom WebGL2 engine
- **Rust backend** (axum + SQLite)
- **@webgame/ui**, a pure React GUI package
- **Web app** built on that GUI
- **Tauri desktop app** built on the same GUI

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/API.md](docs/API.md) and [docs/GAME_FORMAT.md](docs/GAME_FORMAT.md).

## Prerequisites
Node 22.12+ (tested on 24; vitest and jsdom need 22.12+), Rust stable (tested on 1.96), and on Windows the WebView2 runtime plus MSVC build tools for Tauri.

## Quick start (dev)
```sh
npm install                    # once, from the repo root
npm run build:engine           # backend serves packages/engine/dist/engine.js at /runtime/engine.js
npm run build:ui               # web/desktop apps consume the built GUI package
npm run examples               # packs examples/* into examples/dist/*.zip
npm run dev:backend            # http://localhost:8080
npm run dev:web                # http://localhost:5173 (proxies the API)
npm run dev:desktop            # Tauri window (needs the backend running)
```
To seed a demo account and the example games, see [backend/README.md](backend/README.md).

**Testing on other devices (LAN):** the dev server listens on localhost only. To let phones or other machines on your network reach it, start it with `WEBGAME_LAN=1 npm run dev:web` and open `http://<your-LAN-IP>:5173`. Everyone on that network can then use the dev app and its API, so only do this on a network you trust and always set `JWT_SECRET` for the backend. Without `JWT_SECRET`, the backend uses a random secret per run, so logins don't survive a restart. Vite's file serving is limited to the app sources either way; the database and `.env` files are never served. Browsers block gamepads on plain-`http` LAN addresses, and the engine then simply runs without gamepad input.

## Features
- **Home & discover**: a sectioned home page (Featured, Trending, New releases, a daily Creator spotlight, Recently updated, Player collections, tags) and the full catalogue at `/browse`.
- **Search**: `/search` with Games, People, Collections and Tags tabs (best-match game order, people by name or @username, tags by #tag), recent searches kept on your device, and a tags index at `/tags`. Each tag has its own page (`/tags/{tag}`) with its games and the collections featuring it.
- **Continue playing**: a home shelf of your recently played games and a private play history at `/me/history` (remove one or clear all; marks games updated since you last played). Game and public collection pages list the posts about them.
- **Play & share**: upload games as `.zip` bundles, browse/search/sort by tags (including Trending and Recently updated), ratings, favorites, "More like this", and release notes with an "Updated" badge.
- **Leaderboards**: daily, weekly and all-time boards, lower-is-better and time scores, and boards games can show in-game.
- **Profiles**: public profiles at `/u/{name}` (and `/me`) with a banner, bio, up to 3 links, stats, up to 4 featured games, Overview/Games/Screenshots/Collections sections, Copy link and profile reports.
- **Posts**: short text posts (edit within 24 hours, save posts privately to `/me/saved`, mute a post's notifications, heart replies; pin one to the top of your profile) with up to 4 images (re-encoded, location data stripped, optional alt text), an attach picker for games and collections, and drafts kept on your device, (with clickable links and an optional game or collection attachment) on your profile, at `/p/{id}` and in followers' feeds, with hearts and a flat reply thread (authors can turn replies off) and reply/heart notifications; posts and replies are reportable.
- **Social**: follow creators, find them on the Explore creators page (`/creators`, sorted by popular, recently active or new), an activity feed, threaded comment replies with hearts (comments editable for 24 hours), creator pin/lock tools, per-game comment modes (on, replies only, off) with optional slow mode, and in-app notifications (including when someone posts a screenshot of your game; with optional desktop OS notifications, mutes per game or thread, and one polling tab per browser).
- **@mentions**: write `@username` in posts, replies and comments to link a profile and notify them (with suggestions as you type, a "Mentions of me" setting, and no notifications between people who have blocked each other).
- **Blocking**: block anyone from their profile or from any post, reply or comment (in its `⋯` menu); neither of you can follow, reply, heart, comment or notify the other, their posts, replies, comments and screenshots collapse for you, and they drop out of your people search, and you drop out of each other's suggestions. They are never told. Manage blocks in Settings.
- **Collections**: curated, ordered game lists with notes, public (shareable `/c/{id}` links, shown on profiles and game pages) or private.
- **Screenshots**: capture with 📷 or a game's own key, share to a per-game gallery or set as the thumbnail, and see them in the feed (Screenshots tab) and on profiles; every image is re-encoded before use.
- **Controls**: games declare named actions; players remap keys and gamepad buttons per game from a controls panel, and signed-in players' bindings follow their account across devices. Games can show prompts for the device in use.
- **Achievements**: games declare them in `game.json` and call `engine.platform.unlockAchievement(id)`. They show on game pages and profiles.
- **Online multiplayer**: games that declare a `multiplayer` block in `game.json` can play online in co-op or PvP for 2–8 players, using `engine.net`. Players use quick match, create a room and share its code or an invite link (`/games/{id}?room=CODE`), or join by code. The server only relays messages: rooms live in memory and one player's game hosts the match. You must be signed in to play online. Game pages and cards show an Online co-op or Online PvP badge.
- **Cloud saves**: `engine.storage` follows your account across devices, with a localStorage fallback.
- **Game Studio** (`/studio`): write a game in the browser, starting from a template, with a live sandboxed preview, then publish it or export a `.zip`. On desktop you can also open a local game folder.
- **Creator analytics**: dashboard totals and a 30-day plays chart for your games overall and per game.
- **Moderation**: report games, comments, screenshots and collections, plus an admin queue at `/admin` (admins are set with `ADMIN_USERNAMES`; register those accounts before listing them).
- **Security**: untrusted game code runs only in sandboxed iframes, owner previews use short-lived preview tokens, and rate limits protect auth, uploads and comments.
- **Engine**: WebGL2 sprite batching, input with remappable actions, audio, scenes, tilemaps, physics, particles, tweens, bitmap and pixel fonts, 9-slice panels, menu widgets (buttons, sliders, toggles, text fields and lists), frame capture, and an F3 debug overlay. There are eight example games: Space Dodge, Pixel Peaks, Brick Breaker, Ember Garden, Overclock, Kiln Clash, and two online games: Volt Arena (a PvP arena shooter for 2–4 players, with offline bots) and Lantern Link (a co-op puzzle platformer for 1–4 players, also playable solo).
- **Studio extras**: open your own published games, publish updates with release notes, and start from templates including Time trial and Menu & HUD.
- **Navigation & help**: one tidy header (Browse, Creators, Feed, Studio) with an account menu, a mobile menu sheet, a three-column footer, breadcrumbs on edit, stats and follower pages, shared loading and error states, and About and Help pages (`/about`, `/help?topic=`).
- **Sharing & accessibility**: shared links to games, profiles, posts, collections and tag pages show a title, description and image in chat apps and social sites (set `PUBLIC_ORIGIN` for images); hidden content never previews. Moving between pages puts focus on the new page's heading and announces it to screen readers.
- **Desktop**: native menu (Home, Browse, Search, My profile, Play history, Saved posts, Feed, Controls, Notifications, Collections, Creators, Take screenshot, Help and FAQ, About), F11 fullscreen, native open and save dialogs, local game folders in the Studio, opt-in OS notifications, and a configurable server.

See [docs/ROADMAP.md](docs/ROADMAP.md) for shipped and upcoming features and [docs/reviews/](docs/reviews/) for the review history.

## Docker
```sh
JWT_SECRET=change-me PUBLIC_ORIGIN=http://localhost:8080 docker compose up --build
```
CI (`.github/workflows/ci.yml`) builds and tests the engine, UI, backend and desktop crate on every push.

## Production (single process)
```sh
npm run build
cd backend && cargo build --release
WEB_DIST=../apps/web/dist ENGINE_DIST=../packages/engine/dist JWT_SECRET=change-me ./target/release/webgame-server
```

## Agent team
This repo is managed by a team of Claude Code agents in [.claude/agents/](.claude/agents/):

| Agent | Role |
|---|---|
| `project-manager` | Orchestrator: owns docs/contracts, delegates, integrates and verifies |
| `engine-dev` | `packages/engine`, `examples/` |
| `backend-dev` | `backend/` |
| `frontend-dev` | `packages/ui`, `apps/web` |
| `desktop-dev` | `apps/desktop` |
| `qa-reviewer` | Read-only review + end-to-end smoke tests |
| `product-planner` | Owns the roadmap; specs the next feature in `docs/features/` |
| `project-reviewer` | Periodic whole-project reviews in `docs/reviews/` |
| `ux-designer` | Design system (`docs/DESIGN.md`), UI audits and UI-polish specs in `docs/design/` |

Run `claude --agent project-manager` and give it a feature request. It splits the request by area, dispatches the specialists in parallel and verifies the result.
