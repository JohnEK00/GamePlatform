/**
 * F034 (navigation and UI polish, with F037 About and Help) inside the desktop shell
 * (docs/features/F034-navigation-and-ui-polish.md, § 0.13 and § 4 desktop-dev).
 *
 * Always run: `APP_VERSION` / `parseAppVersion` (src/appInfo.ts) and `DesktopAbout` on its own (hash router +
 * server context), which do not need the F034 UI build.
 *
 * Gated on the F034 @webgame/ui build (`AboutPage` exported): the real `App` (HashRouter, the user-configured
 * server) against a mocked server, signed in as `mia`:
 * - `#/about` shows the h2 `This app` with `Pixelforge Arcade Desktop {version}` (tauri.conf.json) and the server
 *   inside a `code` element; `Change in Settings` is `#/settings`.
 * - The footer's `About`, `Help` and `Report a problem` links are hash links.
 * - `#/help?topic=controls` focuses the h2 `Controls and gamepads` (`#help-controls`).
 * - Help → Help and FAQ / About (`app-menu` events `"help"` / `"about"`) open `#/help` / `#/about`.
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (e: { payload: unknown }) => void;
const m = vi.hoisted(() => ({
  invoke: vi.fn(async (_cmd: string, _args?: unknown) => undefined as unknown),
  isTauri: vi.fn(() => true),
  menu: null as Handler | null,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: m.invoke, isTauri: m.isTauri }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, fn: Handler) => {
    if (event === "app-menu") m.menu = fn;
    return () => {
      if (m.menu === fn) m.menu = null;
    };
  }),
}));

import * as ui from "@webgame/ui";
import { App } from "../App";
import { APP_VERSION, parseAppVersion } from "../appInfo";
import { DesktopAbout } from "../DesktopAbout";
import { SERVER_STORAGE_KEY } from "../server";
import { ServerContext } from "../ServerContext";
import confRaw from "../../src-tauri/tauri.conf.json?raw";

/** The F034 UI build (About/Help pages, `PlatformConfig.aboutExtra`) is present. */
const HAS_F034_UI = "AboutPage" in ui;

const SERVER = "http://192.168.1.5:8080";
const VERSION = (JSON.parse(confRaw) as { version: string }).version;

const mia = {
  id: "u9",
  username: "mia",
  displayName: "Mia",
  avatarUrl: null,
  bannerUrl: null,
  bio: "",
  links: [],
  createdAt: "2026-01-01T00:00:00Z",
  role: "user",
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function installServer() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url).pathname;
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return json(mia);
      if (path === "/api/notifications/unread-count") return json({ unread: 0, latestAt: null, pollAfterSecs: 60 });
      if (path === "/api/games") return json({ items: [], total: 0, page: 1, perPage: 12 });
      if (path === "/api/creators") return json({ items: [], total: 0, page: 1, perPage: 24 });
      return json({ error: { code: "not_found", message: "Not found" } }, 404);
    }),
  );
}

/** Wide screen, no reduced motion: every media query is false. */
function installMatchMedia() {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })),
  );
}

async function flush(n = 10) {
  for (let i = 0; i < n; i++) await act(async () => {});
}

async function render(node: ReactNode, hash: string) {
  window.location.hash = hash;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await flush();
}

async function waitFor<T>(get: () => T | null | undefined | false, what: string): Promise<T> {
  for (let i = 0; i < 50; i++) {
    const v = get();
    if (v) return v;
    await flush(2);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const thisApp = () =>
  Array.from(document.querySelectorAll<HTMLHeadingElement>("h2")).find((h) => (h.textContent ?? "").trim() === "This app");
const linkByText = (scope: ParentNode, text: string) =>
  Array.from(scope.querySelectorAll<HTMLAnchorElement>("a")).find((a) => (a.textContent ?? "").trim() === text);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem(SERVER_STORAGE_KEY, SERVER);
  localStorage.setItem("webgame.token", "tok");
  m.isTauri.mockReturnValue(true);
  m.menu = null;
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  Element.prototype.scrollIntoView = function () {};
  installMatchMedia();
  installServer();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  localStorage.clear();
  window.location.hash = "";
});

describe("F034 desktop: app info", () => {
  it("APP_VERSION is tauri.conf.json's version", () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(APP_VERSION).toBe(VERSION);
  });

  it("parseAppVersion falls back to 'unknown'", () => {
    expect(parseAppVersion('{"version":"1.2.3"}')).toBe("1.2.3");
    expect(parseAppVersion("{}")).toBe("unknown");
    expect(parseAppVersion('{"version":""}')).toBe("unknown");
    expect(parseAppVersion('{"version":3}')).toBe("unknown");
    expect(parseAppVersion("null")).toBe("unknown");
    expect(parseAppVersion("not json")).toBe("unknown");
  });
});

describe("F034 desktop: DesktopAbout", () => {
  it("renders the version, the server in a code element and a hash link to Settings", async () => {
    await render(
      <ServerContext.Provider value={{ server: SERVER, isDefault: false, setServer: () => {} }}>
        <HashRouter>
          <DesktopAbout />
        </HashRouter>
      </ServerContext.Provider>,
      "#/about",
    );
    const ps = Array.from(host!.querySelectorAll("p"));
    expect(ps).toHaveLength(2);
    expect(ps[0].textContent).toBe(`Pixelforge Arcade Desktop ${VERSION}`);
    expect(ps[1].textContent).toBe(`Server: ${SERVER} · Change in Settings`);
    expect(ps[1].querySelector("code")?.textContent).toBe(SERVER);
    const link = linkByText(host!, "Change in Settings");
    expect(link?.getAttribute("href")).toBe("#/settings");
    await act(async () => link!.click());
    expect(window.location.hash).toBe("#/settings");
  });
});

describe.skipIf(!HAS_F034_UI)("F034 desktop: #/about and #/help (needs the F034 @webgame/ui build)", () => {
  it("#/about shows This app with the version and the configured server", async () => {
    await render(<App />, "#/about");
    const h2 = await waitFor(thisApp, "This app section");
    const section = h2.closest("section")!;
    expect(section.getAttribute("aria-labelledby")).toBe("about-app");
    expect(section.textContent).toContain(`Pixelforge Arcade Desktop ${VERSION}`);
    expect(Array.from(section.querySelectorAll("code")).map((c) => c.textContent)).toContain(SERVER);
    expect(linkByText(section, "Change in Settings")?.getAttribute("href")).toBe("#/settings");
  });

  it("the footer's About, Help and Report a problem links are hash links", async () => {
    await render(<App />, "#/");
    const nav = await waitFor(() => document.querySelector<HTMLElement>('footer nav[aria-label="Footer"]'), "footer nav");
    expect(linkByText(nav, "About")?.getAttribute("href")).toBe("#/about");
    expect(linkByText(nav, "Help")?.getAttribute("href")).toBe("#/help");
    expect(linkByText(nav, "Report a problem")?.getAttribute("href")).toBe("#/help?topic=reporting");
  });

  it("#/help?topic=controls focuses the Controls and gamepads heading", async () => {
    await render(<App />, "#/help?topic=controls");
    const h2 = await waitFor(() => document.getElementById("help-controls"), "controls topic");
    expect(h2.tagName).toBe("H2");
    expect(h2.textContent).toBe("Controls and gamepads");
    await waitFor(() => document.activeElement === h2, "focus on #help-controls");
  });
});

describe.skipIf(!HAS_F034_UI)("F034 desktop: Help menu (needs the F034 @webgame/ui build)", () => {
  it("the menu events 'help' and 'about' open #/help and #/about", async () => {
    await render(<App />, "#/");
    const menu = await waitFor(() => m.menu, "app-menu listener");
    await act(async () => menu({ payload: "help" }));
    expect(window.location.hash).toBe("#/help");
    await waitFor(() => document.getElementById("help-controls"), "help page");

    await act(async () => menu({ payload: "about" }));
    expect(window.location.hash).toBe("#/about");
    await waitFor(thisApp, "This app section");
  });
});
