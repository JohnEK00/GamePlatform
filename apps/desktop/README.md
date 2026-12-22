# @webgame/desktop — Pixelforge Arcade (Tauri v2)

Desktop shell that mounts `<WebGameApp>` from `@webgame/ui` (hash router; composed from its public parts
`WebGameProviders` + `HashRouter` + `WebGameRoutes` so desktop-only `MenuStatusToasts` can use the UI's toasts) inside a Tauri v2 webview and adds:

- **Native file picker** (`platform.pickFile`): the Rust command `pick_file(filters)` opens the native dialog
  (tauri-plugin-dialog Rust API, filters derived from the field's `accept` string), reads the chosen file (regular file,
  max 60 MB) and returns `{ ticket, name, size }`; `read_picked(ticket)` then returns the bytes as a raw `ArrayBuffer`
  and consumes the ticket (single use, at most 4 pending). The webview never passes a filesystem path, so it can only
  read files the user picked. In a plain browser (`npm run dev`) it falls back to `<input type=file>`.
- **Server setting** (`platform.extraSettings` → "Server" panel on `/settings`): URL input, *Test connection*
  (`GET /api/health`), *Save* (persisted in `localStorage["webgame.desktop.server"]`, default `http://localhost:8080`,
  or `VITE_API_BASE_URL` at build time). Saving re-mounts the app (`key={server}`).
- **Offline / first-run banner** above the app when the server is unreachable (retries every 10 s, inline
  "Change server" form).
- **Window state** persisted by `tauri-plugin-window-state`.
- **Open local game folder** (`platform.openLocalProject`, used by the Studio at `#/studio`): `pick_project_folder()`
  opens the native folder dialog and reads the folder in Rust with the upload rules from docs/GAME_FORMAT.md:
  ≤ 2000 files and ≤ 200 MB (game.json included), allowed extensions only (others are skipped and listed),
  dotfiles/dot-folders, `__MACOSX`, `Thumbs.db`, `desktop.ini` skipped silently, symlinks/junctions never
  followed, every file re-checked to resolve inside the folder, ≤ 32 levels deep, `game.json` required at the
  root (or inside a single wrapper folder) and parsed as a JSON object. It returns
  `{ ticket, folder, manifest, files: [{ path, size, text? }], skipped, skippedCount }`: text files
  (js/json/txt/css/svg) are inline strings; each binary file is fetched once as a raw `ArrayBuffer` with
  `read_project_file(ticket, path)`. Tickets are single use per file, expire after 5 minutes, at most 2 pending
  projects; `release_project(ticket)` drops the rest after a failure. In a plain browser `openLocalProject` is
  left undefined, so the Studio uses `<input webkitdirectory>`.
- **Native "Save as"** (`platform.saveFile`, used by the Studio's *Export .zip*): the bytes go to `save_file` as a
  raw IPC body (no JSON number array) with the suggested name percent-encoded in the `x-file-name` header. Rust
  sanitises the name, shows the save dialog filtered by its extension and writes only to the chosen path (≤ 100 MB).
  Returns `true` (saved) / `false` (cancelled).
- **OS notifications** (F007, `platform.osNotifications`, opt-in per device): Settings shows "Show desktop
  notifications" (`src/OsNotificationSetting.tsx`, off by default, stored as
  `localStorage["webgame.desktop.osNotifications"] = "1"`, key removed when off). Turning it on calls
  `request_os_notifications` (the OS is asked only where it requires it); "denied" keeps it off with "Notifications are
  blocked in your system settings." The UI decides when and what to show (window unfocused, newer than its device
  watermark, summary text only) and calls `show_os_notification(title, body)` (`src-tauri/src/notify.rs`), which strips
  control and bidi characters, requires title 1–64 / body 1–240 characters, and allows 5 per 60 s (token bucket; over the
  limit nothing is shown). `os_notifications_status` returns `granted | denied | prompt`, or `unsupported` in builds
  without the `os-notifications` Cargo feature, where the setting is not rendered. Clicking a toast uses the platform
  default (focus/open the app); there is no deep link.
- **Native menu** (`src-tauri/src/menu.rs`):
  - File → Upload a game (`#/upload`), Open local game folder… (Ctrl+O; on `#/studio` it dispatches the
    `STUDIO_OPEN_FOLDER_EVENT` window event from @webgame/ui, otherwise it sets `window.__webgameStudioOpenPending`
    and navigates to `#/studio`, so loading goes through the Studio's normal Open folder flow), Settings (`#/settings`), Quit
  - View → Home (`#/`, F032), Browse games (`#/browse`, F032), Search (`#/search`, F033), My profile (`#/me`), Play history (`#/me/history`, F043), Saved posts (`#/me/saved`, F055), Feed (Ctrl+Shift+F, `#/feed`), Notifications (Ctrl+Shift+N, `#/notifications`), Collections (Ctrl+Shift+L, `#/collections`), Creators (`#/creators`, F035), Take screenshot
    (Ctrl+Shift+S), Controls (Ctrl+Shift+K), Reload (Ctrl+R), Toggle fullscreen (F11), Toggle developer tools (debug builds only).
    Labels are sentence case (docs/DESIGN.md). With no game player or Studio preview open, Take screenshot and Controls
    show the polite toast "Open a game first" instead of doing nothing.
  - Help → Help and FAQ (`#/help`), Make a game (`#/docs`), About (`#/about`: version and server)

  F034: there is no native About dialog. `/about`'s "This app" section is `platform.aboutExtra` =
  `src/DesktopAbout.tsx`, showing `Pixelforge Arcade Desktop {version}` (from `tauri.conf.json`, bundled via a `?raw`
  import in `src/appInfo.ts`) and the configured server with a link to Settings.

  Reload, fullscreen, devtools and quit run in Rust. Navigation items are emitted to the webview as the
  `app-menu` event (payload = item id) and handled in `src/nativeMenu.ts`. F11 also has a webview key listener
  (`toggle_fullscreen` command); Rust ignores a second toggle within 300 ms so the accelerator and the listener
  never double-toggle.

## Prerequisites (Windows)

- Node 24 + the repo's `node_modules` (installed from the repo root).
- Rust stable (1.80+) with the **MSVC** toolchain, and *Visual Studio Build Tools* with
  "Desktop development with C++" (MSVC + Windows SDK).
- **Microsoft Edge WebView2 Runtime** (preinstalled on Windows 10/11; bundles use the download bootstrapper).
- macOS/Linux: see the Tauri prerequisites (Xcode CLT / webkit2gtk-4.1 etc.).

## Develop

```sh
npm run build -w @webgame/ui          # the desktop app consumes packages/ui/dist (dev and build)
npm run dev:backend                   # API on http://localhost:8080 (separate terminal)
npm run dev:desktop                   # = npm run tauri -w @webgame/desktop -- dev  (starts Vite on :1420)
```

`npm run dev -w @webgame/desktop` alone serves the frontend at http://localhost:1420 in a normal browser.
The backend's default `CORS_ORIGINS` already includes `http://localhost:1420`, `http://tauri.localhost` and
`tauri://localhost`; for a remote server add those origins to its `CORS_ORIGINS`.

## Build

```sh
npm run build -w @webgame/desktop               # typecheck + Vite build → apps/desktop/dist
cd apps/desktop/src-tauri && cargo build        # debug binary (target/debug/pixelforge-arcade.exe)
cd apps/desktop/src-tauri && cargo test         # unit tests: picker tickets, folder validation (temp dirs), save names, F11 debounce, notification sanitising/rate limit
npm run tauri -w @webgame/desktop -- build      # release bundles (MSI/NSIS) in src-tauri/target/release/bundle
```

### OS notifications and disk use (`os-notifications` feature)

`tauri-plugin-notification` is an optional dependency behind the default-on Cargo feature `os-notifications`.
Build without it (no OS notifications; the Settings toggle is hidden) on space-constrained machines:

```sh
cd apps/desktop/src-tauri && cargo build --no-default-features
npm run tauri -w @webgame/desktop -- dev -- --no-default-features
```

Measured on Windows (x86_64-pc-windows-msvc, slim dev profile, `CARGO_INCREMENTAL=0`), each after `cargo clean`
and `cargo build`:

| | `target/debug` | `cargo tree -d -e normal \| wc -l` |
|---|---|---|
| without the plugin (`--no-default-features`) | 1158.5 MB | 356 |
| with the plugin (default) | 1206.1 MB | 388 |
| delta | **+47.6 MB** | +32 |

No second `windows`/`windows-sys`/`windows-core` version is added: `tauri-winrt-notification` reuses `windows` 0.62
(already built for tao/WebView2). It does enable extra `windows` features, so switching between the two feature sets
in one target dir rebuilds `windows`, `webview2-com`, `tao`, `wry` and `tauri` under a new hash. The old copies stay,
and alternating builds can temporarily add about 350 MB until `cargo clean`. The only new duplicate on Windows is
`cpufeatures` 0.2/0.3 (via `rand` 0.10); the other extra lines come from Linux/macOS-only crates (`zbus`, `notify-rust`,
`mac-notification-sys`).

## Layout

```
apps/desktop/
├─ index.html, vite.config.ts     Vite (port 1420, strictPort, envPrefix VITE_/TAURI_)
├─ src/                           main.tsx, App.tsx, platform.ts (pickFile, openLocalProject, saveFile, osNotifications),
│                                 OsNotificationSetting.tsx (desktop notifications toggle),
│                                 nativeMenu.ts (menu events, F11), server.ts (setting + health),
│                                 ServerForm.tsx (settings panel), OfflineBanner.tsx, desktop.css
├─ app-icon.png, scripts/gen-icon.mjs   icon source (regenerate all icons: npm run icons -w @webgame/desktop)
└─ src-tauri/                     Rust crate: lib.rs (plugins + pick_file/read_picked), project.rs (folder reading),
                                  save.rs (save_file), menu.rs (native menu, fullscreen), notify.rs (OS notifications),
                                  tauri.conf.json,
                                  capabilities/, icons/
```

## Security notes

- Capabilities (`capabilities/default.json`) are least privilege: only `core:event:allow-listen` /
  `core:event:allow-unlisten` (menu events). Dialogs, menu, fullscreen and window state are used from Rust only,
  so no dialog/window/window-state permissions are granted to the webview. `tauri-plugin-notification` is likewise used
  from Rust only: no `notification:*` permission and no `@tauri-apps/plugin-notification` npm package.
- The webview never passes filesystem paths: every read or write goes to a file/folder the user chose in a native
  dialog that Rust opened.

- CSP (`tauri.conf.json`): scripts only from the app itself; `connect-src`/`frame-src`/`img-src` allow any
  `http:`/`https:` origin because the API server is user-configurable. Games still run in the
  `sandbox="allow-scripts allow-pointer-lock"` iframe served by the backend.
- The capability (`capabilities/default.json`) only applies to the local `main` window content, so remote pages
  and game iframes cannot invoke `pick_file`/`read_picked`. It grants no dialog permissions (least privilege): the
  dialog is opened from Rust, so the frontend has no `dialog:allow-open` and there is no arbitrary-path read command.

## External links
Links that open a new window (`target="_blank"`, such as "Open image" in the screenshot lightbox or the admin report thumbnails) open in the default system browser, never in a second app window. Only plain `http(s)` URLs are opened, at most one every 500 ms; see `src-tauri/src/external.rs` and ARCHITECTURE § "F015 desktop note: external links".
