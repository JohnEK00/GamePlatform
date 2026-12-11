/**
 * Webview side of the native menu (src-tauri/src/menu.rs) and the F11 shortcut.
 * Rust handles window actions itself; navigation items arrive as the `app-menu` event with the item id.
 * `"collections"` (View → Collections, F008) navigates to `/collections`, which the UI redirects to the user's
 * collections page (or to login when signed out). `"profile"` (View → My Profile, F028) navigates to `/me`, which
 * the UI redirects to the user's profile (or to login when signed out). `"history"` (View → Play History, F043)
 * navigates to the private play history `/me/history` (login when signed out). `"creators"` (View → Creators, F035)
 * navigates to the public `/creators` page. `"home"` (View → Home, F032) navigates to the sectioned home page `/`
 * and `"browse"` (View → Browse games, F032) to the full game grid `/browse`. `"search"` (View → Search, F033)
 * navigates to `/search`, whose field is focused on a wide layout when the query is empty. `"help"` (Help → Help and FAQ, F034)
 * navigates to `/help` and `"about"` (Help → About Pixelforge Arcade, F034) to `/about`, whose "This app" section
 * shows the desktop version and server (src/DesktopAbout.tsx); there is no native About dialog any more.
 * `"screenshot"` (View → Take Screenshot) dispatches `PLAYER_SCREENSHOT_EVENT` for the mounted player or Studio
 * preview and does not navigate; with neither mounted it does nothing. `"controls"` (View → Controls) likewise
 * dispatches `PLAYER_CONTROLS_EVENT` to open the controls panel, without navigating.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { PLAYER_CONTROLS_EVENT, PLAYER_SCREENSHOT_EVENT, STUDIO_OPEN_FOLDER_EVENT } from "@webgame/ui";
import { isTauri } from "./platform";

export const MENU_EVENT = "app-menu";

const ROUTES: Record<string, string> = {
  upload: "/upload",
  settings: "/settings",
  home: "/",
  browse: "/browse",
  search: "/search",
  profile: "/me",
  history: "/me/history",
  feed: "/feed",
  notifications: "/notifications",
  collections: "/collections",
  creators: "/creators",
  help: "/help",
  docs: "/docs",
  about: "/about",
  "open-folder": "/studio",
};

/** Hash-router navigation (the app uses routerMode "hash"; setting the hash fires popstate). */
export function navigate(route: string): void {
  if (window.location.hash !== `#${route}`) window.location.hash = route;
}

/**
 * File → "Open local game folder…": runs the Studio's own Open folder flow (`platform.openLocalProject`, error
 * toasts), via the @webgame/ui contract (docs/ARCHITECTURE.md "v2 features"). On the Studio already, dispatch
 * `STUDIO_OPEN_FOLDER_EVENT`; otherwise set the pending flag, which the Studio consumes on mount, and navigate.
 */
export function openFolderInStudio(): void {
  const route = window.location.hash.slice(1).split("?")[0];
  if (route === "/studio") {
    window.dispatchEvent(new CustomEvent(STUDIO_OPEN_FOLDER_EVENT));
  } else {
    window.__webgameStudioOpenPending = true;
    navigate("/studio");
  }
}

/** Installs the menu-event listener and the F11 key handler. Returns a cleanup function. */
export function installNativeIntegrations(): () => void {
  if (!isTauri()) return () => {};

  let disposed = false;
  let unlisten: (() => void) | null = null;
  listen<string>(MENU_EVENT, ({ payload }) => {
    if (payload === "screenshot") window.dispatchEvent(new CustomEvent(PLAYER_SCREENSHOT_EVENT));
    else if (payload === "controls") window.dispatchEvent(new CustomEvent(PLAYER_CONTROLS_EVENT));
    else if (payload === "open-folder") openFolderInStudio();
    // Own keys only: a payload like "constructor" must not resolve through Object.prototype.
    else if (typeof payload === "string" && Object.prototype.hasOwnProperty.call(ROUTES, payload)) navigate(ROUTES[payload]);
  })
    .then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    })
    .catch((e) => console.warn("menu events unavailable", e));

  // The menu's F11 accelerator may not fire while the webview has focus; Rust de-duplicates double toggles.
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "F11" && !e.repeat) {
      e.preventDefault();
      invoke("toggle_fullscreen").catch(() => {});
    }
  };
  window.addEventListener("keydown", onKey, true);

  return () => {
    disposed = true;
    unlisten?.();
    window.removeEventListener("keydown", onKey, true);
  };
}
