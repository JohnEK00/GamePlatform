/**
 * Review 17 desktop findings, against the real `App` (and the real @webgame/ui) with a mocked server.
 *
 * - D1: the offline banner is in normal flow above the app (`position: relative`), never sticky or fixed, so it
 *   cannot cover the sticky `.pf-header` once the page scrolls. It is still announced (`role="alert"`).
 * - D3: View → Take screenshot and View → Controls with no game player or Studio preview mounted show the polite
 *   info toast "Open a game first" (the @webgame/ui toast region) and dispatch nothing; with a player mounted they
 *   dispatch the player events and show no toast.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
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

import { PLAYER_CONTROLS_EVENT, PLAYER_SCREENSHOT_EVENT } from "@webgame/ui";
import { App } from "../App";
import { NO_GAME_MESSAGE } from "../nativeMenu";
import { SERVER_STORAGE_KEY } from "../server";
import desktopCss from "../desktop.css?raw";

const SERVER = "http://192.168.1.5:8080";

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let style: HTMLStyleElement | null = null;
let serverUp = true;
const cleanups: Array<() => void> = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function installServer() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (!serverUp) throw new TypeError("Failed to fetch");
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url).pathname;
      if (path === "/api/health") return json({ status: "ok" });
      return json({ error: { code: "not_found", message: "Not found" } }, 404);
    }),
  );
}

async function flush(n = 10) {
  for (let i = 0; i < n; i++) await act(async () => {});
}

async function mount(hash: string) {
  window.location.hash = hash;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<App />));
  await flush();
}

async function waitFor<T>(get: () => T | null | undefined, what: string): Promise<T> {
  for (let i = 0; i < 50; i++) {
    const v = get();
    if (v) return v;
    await flush(2);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function capture(...events: string[]): string[] {
  const seen: string[] = [];
  for (const e of events) {
    const fn = () => seen.push(e);
    window.addEventListener(e, fn);
    cleanups.push(() => window.removeEventListener(e, fn));
  }
  return seen;
}

const toasts = () => Array.from(document.querySelectorAll<HTMLElement>(".pf-toasts .pf-toast"));

/** The declarations of the stylesheet rule whose selector list is exactly `selector`. */
function ruleBody(css: string, selector: string): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (match[1].trim() === selector) return match[2];
  }
  throw new Error(`no rule for ${selector}`);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem(SERVER_STORAGE_KEY, SERVER);
  m.isTauri.mockReturnValue(true);
  m.menu = null;
  serverUp = true;
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  Element.prototype.scrollIntoView = function () {};
  installServer();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  style?.remove();
  style = null;
  for (const fn of cleanups.splice(0)) fn();
  document.querySelectorAll(".pf-player, .pf-studio-preview").forEach((el) => el.remove());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  localStorage.clear();
  window.location.hash = "";
});

describe("review 17 D1: the offline banner never covers the sticky header", () => {
  it("desktop.css keeps .pfd-banner in normal flow: relative, no sticky/fixed, no top, no z-index", () => {
    const body = ruleBody(desktopCss, ".pfd-banner");
    expect(body).toMatch(/position:\s*relative\s*;/);
    expect(desktopCss).not.toMatch(/position:\s*(sticky|fixed)/);
    expect(body).not.toMatch(/(^|[\s;])top\s*:/);
    expect(body).not.toMatch(/z-index\s*:/);
  });

  it("offline: the banner is announced, sits before the app header in the DOM and computes to position relative", async () => {
    style = document.createElement("style");
    style.textContent = desktopCss;
    document.head.appendChild(style);
    serverUp = false;
    await mount("#/");
    const banner = await waitFor(() => document.querySelector<HTMLElement>(".pfd-banner"), "offline banner");
    expect(banner.getAttribute("role")).toBe("alert");
    expect(getComputedStyle(banner).position).toBe("relative");
    const header = await waitFor(() => document.querySelector<HTMLElement>(".pf-header"), "app header");
    // Banner first in normal flow: it scrolls away and the sticky header is never underneath it.
    expect(banner.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(banner.contains(header)).toBe(false);
  });
});

describe("review 17 D3: Take screenshot and Controls with no game open", () => {
  it("show the polite toast 'Open a game first' and dispatch nothing", async () => {
    const seen = capture(PLAYER_SCREENSHOT_EVENT, PLAYER_CONTROLS_EVENT);
    await mount("#/");
    const menu = await waitFor(() => m.menu, "app-menu listener");
    expect(document.querySelector(".pf-player, .pf-studio-preview")).toBeNull();

    await act(async () => menu({ payload: "screenshot" }));
    await flush();
    const first = await waitFor(() => toasts()[0], "toast");
    expect(first.textContent).toContain(NO_GAME_MESSAGE);
    expect(NO_GAME_MESSAGE).toBe("Open a game first");
    // Polite: an info toast (role="status") inside the polite live region.
    expect(first.getAttribute("role")).toBe("status");
    expect(first.closest(".pf-toasts")!.getAttribute("aria-live")).toBe("polite");

    await act(async () => menu({ payload: "controls" }));
    await flush();
    expect(toasts().filter((t) => (t.textContent ?? "").includes(NO_GAME_MESSAGE))).toHaveLength(2);
    expect(seen).toEqual([]);
    expect(window.location.hash).toBe("#/");
  });

  it("with a player mounted, dispatch the player events and show no toast", async () => {
    const seen = capture(PLAYER_SCREENSHOT_EVENT, PLAYER_CONTROLS_EVENT);
    await mount("#/");
    const menu = await waitFor(() => m.menu, "app-menu listener");
    const player = document.createElement("div");
    player.className = "pf-player";
    document.body.appendChild(player);

    await act(async () => menu({ payload: "screenshot" }));
    await act(async () => menu({ payload: "controls" }));
    await flush();
    expect(seen).toEqual([PLAYER_SCREENSHOT_EVENT, PLAYER_CONTROLS_EVENT]);
    expect(toasts()).toHaveLength(0);
  });
});
