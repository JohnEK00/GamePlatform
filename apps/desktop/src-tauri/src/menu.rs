//! Native application menu. Window actions (reload, fullscreen, devtools, quit) run in Rust;
//! navigation items are forwarded to the webview as a `MENU_EVENT` event whose payload is the item id
//! (`"upload"`, `"open-folder"`, `"settings"`, `"home"`, `"browse"`, `"search"`, `"profile"`, `"history"`, `"saved"`, `"feed"`, `"notifications"`, `"collections"`, `"creators"`,
//! `"help"`, `"docs"`, `"about"`, `"screenshot"`, `"controls"`), handled in src/nativeMenu.ts.
//! `"help"` (Help → Help and FAQ) and `"about"` (Help → About Pixelforge Arcade) open the web pages `/help` and
//! `/about` (F034; no accelerators). `/about` shows the app version and server, replacing the native About dialog. `"profile"` is View → My profile (no accelerator,
//! F028), which opens the user's own profile via `/me`. `"history"` is View → Play history (directly after My
//! profile, no accelerator, F043), which opens the private play history `/me/history`. `"saved"` is View → Saved
//! posts (directly after Play history, no accelerator, F055), which opens the private `/me/saved`. `"notifications"` is View → Notifications (`CmdOrCtrl+Shift+N`, F007);
//! `"collections"` is View → Collections (`CmdOrCtrl+Shift+L`, F008), which opens the user's collections.
//! `"creators"` is View → Creators (no accelerator, F035), which opens the public `/creators` page.
//! `"home"` (View → Home) and `"browse"` (View → Browse games) open the sectioned home page `/` and the full game
//! grid `/browse` (F032); both sit at the top of View and have no accelerator. `"search"` (View → Search, F033,
//! directly after Browse games, no accelerator) opens `/search`.
//! `"screenshot"` (View → Take screenshot, `CmdOrCtrl+Shift+S`) is a native accelerator, so it fires even while
//! the sandboxed game iframe has focus; the webview turns it into `PLAYER_SCREENSHOT_EVENT`. Likewise
//! `"controls"` (View → Controls, `CmdOrCtrl+Shift+K`) becomes `PLAYER_CONTROLS_EVENT` (opens the controls panel).

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuBuilder, MenuEvent, MenuItem, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};

pub const MENU_EVENT: &str = "app-menu";
const MAIN_WINDOW: &str = "main";
/// Ids forwarded to the webview.
const FORWARDED: &[&str] = &[
    "upload",
    "open-folder",
    "settings",
    "home",
    "browse",
    "search",
    "profile",
    "history",
    "saved",
    "feed",
    "notifications",
    "collections",
    "creators",
    "help",
    "docs",
    "about",
    "screenshot",
    "controls",
];

/// Menu accelerators by item id (`quit` adds `CmdOrCtrl+Q` on macOS only). Native accelerators fire before the
/// game iframe sees the key, so each must be impossible to type into an F019 `ui.textField`: it needs Ctrl/Cmd
/// *without* Alt (AltGr is Ctrl+Alt on Windows and types characters), or is a function key, and it is never a
/// paste shortcut. Enforced by `accelerators_never_collide_with_text_entry`.
const ACCELERATORS: &[(&str, &str)] = &[
    ("open-folder", "CmdOrCtrl+O"),
    ("feed", "CmdOrCtrl+Shift+F"),
    ("notifications", "CmdOrCtrl+Shift+N"),
    ("collections", "CmdOrCtrl+Shift+L"),
    ("screenshot", "CmdOrCtrl+Shift+S"),
    ("controls", "CmdOrCtrl+Shift+K"),
    ("reload", "CmdOrCtrl+R"),
    ("fullscreen", "F11"),
];

/// The View submenu as (id, label) groups, separated in the menu. `&` marks the Alt mnemonic, which must be unique
/// within View (`view_mnemonics_are_unique`).
const VIEW_GROUPS: &[&[(&str, &str)]] = &[
    &[
        ("home", "&Home"),
        ("browse", "&Browse games"),
        ("search", "Se&arch"),
        ("profile", "My &profile"),
        ("history", "Play h&istory"),
        ("saved", "Sa&ved posts"),
    ],
    &[
        ("feed", "F&eed"),
        ("notifications", "&Notifications"),
        ("collections", "Co&llections"),
        ("creators", "Crea&tors"),
        ("screenshot", "Take &screenshot"),
        ("controls", "&Controls"),
    ],
    &[("reload", "&Reload"), ("fullscreen", "Toggle &fullscreen")],
];
/// View → Toggle developer tools (debug builds only).
const DEVTOOLS_LABEL: &str = "Toggle &developer tools";
/// File → Upload a game (DESIGN.md sentence case).
const UPLOAD_LABEL: &str = "&Upload a game";

fn accelerator(id: &str) -> Option<&'static str> {
    ACCELERATORS
        .iter()
        .find(|(item, _)| *item == id)
        .map(|(_, accel)| *accel)
}

/// A menu item with its accelerator from `ACCELERATORS`, if any.
fn item<R: Runtime>(app: &AppHandle<R>, id: &str, label: &str) -> tauri::Result<MenuItem<R>> {
    let builder = MenuItemBuilder::with_id(id, label);
    match accelerator(id) {
        Some(accel) => builder.accelerator(accel),
        None => builder,
    }
    .build(app)
}

/// The F11 menu accelerator and the webview's F11 key listener can both fire for one key press;
/// toggles closer together than this are treated as one.
const TOGGLE_DEBOUNCE: Duration = Duration::from_millis(300);

#[derive(Default)]
pub struct FullscreenToggle(Mutex<Option<Instant>>);

impl FullscreenToggle {
    /// True when a toggle should happen now (and records it).
    fn should_toggle(&self, now: Instant) -> bool {
        let mut last = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if last.is_some_and(|t| now.saturating_duration_since(t) < TOGGLE_DEBOUNCE) {
            return false;
        }
        *last = Some(now);
        true
    }
}

fn toggle_fullscreen_window<R: Runtime>(window: &WebviewWindow<R>, toggle: &FullscreenToggle) {
    if toggle.should_toggle(Instant::now()) {
        let on = window.is_fullscreen().unwrap_or(false);
        let _ = window.set_fullscreen(!on);
    }
}

/// F11 from the webview's key listener.
#[tauri::command]
pub fn toggle_fullscreen(window: WebviewWindow, toggle: State<'_, FullscreenToggle>) {
    toggle_fullscreen_window(&window, &toggle);
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let quit = MenuItemBuilder::with_id("quit", "&Quit");
    #[cfg(target_os = "macos")]
    let quit = quit.accelerator("CmdOrCtrl+Q");
    let file = SubmenuBuilder::new(app, "&File")
        .item(&item(app, "upload", UPLOAD_LABEL)?)
        .item(&item(app, "open-folder", "&Open local game folder…")?)
        .separator()
        .item(&item(app, "settings", "&Settings")?)
        .separator()
        .item(&quit.build(app)?)
        .build()?;

    let mut view = SubmenuBuilder::new(app, "&View");
    for (i, group) in VIEW_GROUPS.iter().enumerate() {
        if i > 0 {
            view = view.separator();
        }
        for (id, label) in *group {
            view = view.item(&item(app, id, label)?);
        }
    }
    #[cfg(debug_assertions)]
    let view = view
        .separator()
        .item(&MenuItemBuilder::with_id("devtools", DEVTOOLS_LABEL).build(app)?);
    let view = view.build()?;

    let help = SubmenuBuilder::new(app, "&Help")
        .item(&item(app, "help", "&Help and FAQ")?)
        .item(&MenuItemBuilder::with_id("docs", "&Make a game").build(app)?)
        .separator()
        .item(&item(app, "about", "&About Pixelforge Arcade")?)
        .build()?;

    let menu = MenuBuilder::new(app);
    // macOS needs an Edit menu for clipboard shortcuts in the webview (Windows/Linux handle them natively).
    #[cfg(target_os = "macos")]
    let menu = menu.item(
        &SubmenuBuilder::new(app, "Edit")
            .undo()
            .redo()
            .separator()
            .cut()
            .copy()
            .paste()
            .select_all()
            .build()?,
    );
    menu.items(&[&file, &view, &help]).build()
}

pub fn handle<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    let id = event.id().0.as_str();
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    match id {
        "quit" => app.exit(0),
        "reload" => {
            let _ = window.reload();
        }
        "fullscreen" => toggle_fullscreen_window(&window, &app.state::<FullscreenToggle>()),
        #[cfg(debug_assertions)]
        "devtools" => {
            if window.is_devtools_open() {
                window.close_devtools();
            } else {
                window.open_devtools();
            }
        }
        id if FORWARDED.contains(&id) => {
            let _ = window.set_focus();
            let _ = app.emit_to(MAIN_WINDOW, MENU_EVENT, id);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fullscreen_toggles_are_debounced() {
        let t = FullscreenToggle::default();
        let start = Instant::now();
        assert!(t.should_toggle(start));
        assert!(
            !t.should_toggle(start + Duration::from_millis(100)),
            "double fire is ignored"
        );
        assert!(t.should_toggle(start + Duration::from_millis(500)));
    }

    #[test]
    fn feed_is_forwarded_to_the_webview() {
        assert!(FORWARDED.contains(&"feed"));
        assert!(FORWARDED.contains(&"screenshot"));
        assert!(FORWARDED.contains(&"controls"));
        assert!(FORWARDED.contains(&"notifications"));
        assert!(FORWARDED.contains(&"collections"));
    }

    #[test]
    fn accelerators_belong_to_menu_items() {
        for (id, _) in ACCELERATORS {
            assert!(
                FORWARDED.contains(id) || ["reload", "fullscreen"].contains(id),
                "unknown menu item {id}"
            );
        }
        assert_eq!(accelerator("controls"), Some("CmdOrCtrl+Shift+K"));
        assert_eq!(accelerator("fullscreen"), Some("F11"));
        assert_eq!(accelerator("upload"), None);
    }

    /// F028: View → My profile is forwarded and has no accelerator (so it cannot collide with text entry).
    #[test]
    fn profile_is_forwarded_without_an_accelerator() {
        assert!(FORWARDED.contains(&"profile"));
        assert_eq!(accelerator("profile"), None);
        assert!(ACCELERATORS.iter().all(|(id, _)| *id != "profile"));
    }

    /// F035: View → Creators is forwarded and has no accelerator.
    #[test]
    fn creators_is_forwarded_without_an_accelerator() {
        assert!(FORWARDED.contains(&"creators"));
        assert_eq!(accelerator("creators"), None);
        assert!(ACCELERATORS.iter().all(|(id, _)| *id != "creators"));
    }

    /// F032: View → Home and View → Browse games are forwarded and have no accelerator.
    #[test]
    fn home_and_browse_are_forwarded_without_accelerators() {
        for id in ["home", "browse"] {
            assert!(FORWARDED.contains(&id), "{id} is forwarded");
            assert_eq!(accelerator(id), None, "{id} has no accelerator");
            assert!(ACCELERATORS.iter().all(|(item, _)| *item != id));
        }
    }

    /// F033: View → Search is forwarded, sits directly after Browse games and has no accelerator.
    #[test]
    fn search_is_forwarded_without_an_accelerator() {
        assert!(FORWARDED.contains(&"search"));
        assert_eq!(accelerator("search"), None);
        assert!(ACCELERATORS.iter().all(|(id, _)| *id != "search"));
        let ids: Vec<&str> = VIEW_GROUPS[0].iter().map(|(id, _)| *id).collect();
        assert_eq!(
            ids,
            ["home", "browse", "search", "profile", "history", "saved"]
        );
        let label = VIEW_GROUPS[0][2].1;
        assert_eq!(label, "Se&arch");
    }

    /// F043: View → Play history is forwarded, sits directly after My profile, has no accelerator and owns the
    /// `i` mnemonic.
    #[test]
    fn history_is_forwarded_without_an_accelerator() {
        assert!(FORWARDED.contains(&"history"));
        assert_eq!(accelerator("history"), None);
        assert!(ACCELERATORS.iter().all(|(id, _)| *id != "history"));
        let group = VIEW_GROUPS[0];
        let at = group
            .iter()
            .position(|(id, _)| *id == "history")
            .expect("history is in the first View group");
        assert_eq!(group[at - 1].0, "profile");
        assert_eq!(group[at].1, "Play h&istory");
    }

    /// F055: View → Saved posts is forwarded, sits directly after Play history, has no accelerator and owns the
    /// `v` mnemonic.
    #[test]
    fn saved_is_forwarded_without_an_accelerator() {
        assert!(FORWARDED.contains(&"saved"));
        assert_eq!(accelerator("saved"), None);
        assert!(ACCELERATORS.iter().all(|(id, _)| *id != "saved"));
        let group = VIEW_GROUPS[0];
        let at = group
            .iter()
            .position(|(id, _)| *id == "saved")
            .expect("saved is in the first View group");
        assert_eq!(group[at - 1].0, "history");
        assert_eq!(group[at].1, "Sa&ved posts");
    }

    /// The Alt mnemonic (the letter after `&`) of every View item, devtools included, is present and unique.
    #[test]
    fn view_mnemonics_are_unique() {
        let labels = VIEW_GROUPS
            .iter()
            .flat_map(|g| g.iter().map(|(_, label)| *label))
            .chain([DEVTOOLS_LABEL]);
        let mut seen: Vec<char> = Vec::new();
        for label in labels {
            let (_, rest) = label
                .split_once('&')
                .unwrap_or_else(|| panic!("{label} has no mnemonic"));
            let c = rest
                .chars()
                .next()
                .expect("a letter after &")
                .to_ascii_lowercase();
            assert!(
                !seen.contains(&c),
                "{label}: mnemonic '{c}' is already used in View"
            );
            seen.push(c);
        }
        assert!(seen.contains(&'a'), "Se&arch owns 'a'");
        assert!(seen.contains(&'i'), "Play h&istory owns 'i'");
        assert!(seen.contains(&'v'), "Sa&ved posts owns 'v'");
    }

    /// DESIGN.md: native menu labels are sentence case (review 17, D7). After the first word, only "FAQ" and the
    /// product name keep capitals; every label keeps its mnemonic.
    #[test]
    fn menu_labels_are_sentence_case() {
        let labels: Vec<&str> = VIEW_GROUPS
            .iter()
            .flat_map(|g| g.iter().map(|(_, label)| *label))
            .chain([DEVTOOLS_LABEL, UPLOAD_LABEL])
            .collect();
        for label in &labels {
            assert!(label.contains('&'), "{label} has no mnemonic");
            let plain = label.replace('&', "");
            for word in plain.split_whitespace().skip(1) {
                assert!(
                    !word.starts_with(|c: char| c.is_ascii_uppercase()),
                    "{label}: '{word}' is capitalized (sentence case)"
                );
            }
        }
        assert_eq!(UPLOAD_LABEL, "&Upload a game");
        assert!(labels.contains(&"My &profile"));
        assert!(labels.contains(&"Take &screenshot"));
        assert!(labels.contains(&"Toggle &fullscreen"));
        assert_eq!(DEVTOOLS_LABEL, "Toggle &developer tools");
    }

    /// Every View item id is either forwarded or handled in Rust.
    #[test]
    fn view_items_are_handled() {
        for (id, _) in VIEW_GROUPS.iter().flat_map(|g| g.iter()) {
            assert!(
                FORWARDED.contains(id) || ["reload", "fullscreen"].contains(id),
                "View item {id} is not handled"
            );
        }
    }

    /// F034: Help → Help and FAQ and Help → About are forwarded (to `/help` and `/about`) and have no accelerator
    /// (F1 would be a bare key, which `f11_is_the_only_bare_accelerator` forbids).
    #[test]
    fn help_and_about_are_forwarded_without_accelerators() {
        for id in ["help", "about"] {
            assert!(FORWARDED.contains(&id), "{id} is forwarded");
            assert_eq!(accelerator(id), None, "{id} has no accelerator");
            assert!(ACCELERATORS.iter().all(|(item, _)| *item != id));
        }
    }

    /// F023: while the on-screen keyboard is open, the only bare (unmodified) key the shell takes from the game is
    /// F11 (fullscreen, which only rescales the game; the panel stays docked in game units). Every other shell
    /// accelerator needs Ctrl/Cmd, so the engine's F3 overlay and any other function key still reach the game.
    #[test]
    fn f11_is_the_only_bare_accelerator() {
        let bare: Vec<&str> = ACCELERATORS
            .iter()
            .filter(|(_, accel)| !accel.contains('+'))
            .map(|(_, accel)| *accel)
            .collect();
        assert_eq!(bare, ["F11"]);
        assert_eq!(accelerator("controls"), Some("CmdOrCtrl+Shift+K"));
    }

    /// F019: native accelerators win over the game iframe, so none may be a key a text field types or pastes.
    #[test]
    fn accelerators_never_collide_with_text_entry() {
        for (id, accel) in ACCELERATORS {
            let parts: Vec<String> = accel.split('+').map(str::to_ascii_lowercase).collect();
            let (key, mods) = parts.split_last().expect("non-empty accelerator");
            let has = |names: &[&str]| mods.iter().any(|m| names.contains(&m.as_str()));
            let function_key = key
                .strip_prefix('f')
                .and_then(|n| n.parse::<u8>().ok())
                .is_some_and(|n| (1..=24).contains(&n));
            assert!(
                !has(&["alt", "option", "altgr"]),
                "{id}: {accel} uses Alt; Ctrl+Alt is AltGr on Windows and types characters"
            );
            assert!(
                function_key
                    || has(&[
                        "cmdorctrl",
                        "commandorcontrol",
                        "ctrl",
                        "control",
                        "cmd",
                        "command",
                        "super"
                    ]),
                "{id}: {accel} has no Ctrl/Cmd and is not a function key, so it is typeable"
            );
            assert!(
                !(key == "v" || key == "insert"),
                "{id}: {accel} would swallow paste"
            );
        }
    }
}
