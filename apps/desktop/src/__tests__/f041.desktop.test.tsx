/**
 * F041 / F048 inside the desktop shell: route-change focus through the hash router, plus the F041 link preview
 * markers in the web app's index.html (docs/features/F041-link-previews-and-route-focus.md, § 0.9 to 0.14, § 0.17 and
 * § 4 desktop-dev). Verification only: no desktop source changes.
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia`, with the Tauri `app-menu` listener captured.
 *
 * Gated on the F048 @webgame/ui build (`useRouteFocusOptOut` exported):
 * - Opening the window on `#/games/g1` (or `#/`) leaves focus where it was and announces nothing.
 * - The native menu `"browse"` (and `"creators"`) sets `location.hash`; once the page loads, its `#pf-main h1` is
 *   focused and `#pf-route-announcer` stays empty (a focused heading is not announced, § 0.10 step 4). This holds as
 *   the first navigation after opening the window, after a link click, and for two menu navigations in a row.
 *   A hash set leaves `history.state` null, so React Router's hash history gives every such location the key
 *   `"default"` (the same key as the initial location); the route-focus manager must still treat it as a new location.
 * - Clicking an in-app hash link (the `#puzzle` chip on a game page) focuses the tag page's h1 `#puzzle`.
 * - A query-only change (`#/browse` → `#/browse?page=2`) does not run the routine.
 * - `#/help?topic=controls` from another page keeps the Help topic focus (the opt-out) and announces `Help`.
 * - On `#/u/mia`, the `Posts` section link keeps focus and `Posts · Mia` is announced (§ 0.11).
 * - `apps/web/index.html` contains `<!-- pf:meta -->` and `<!-- /pf:meta -->` once each, in that order.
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

import * as ui from "@webgame/ui";
import webIndexHtml from "../../../web/index.html?raw";
import { App } from "../App";
import { SERVER_STORAGE_KEY } from "../server";

/** True once the built @webgame/ui contains F048 route focus. */
const HAS_F048_UI = "useRouteFocusOptOut" in ui;
const SERVER = "http://192.168.1.5:8080";
const MIDDLE_DOT = String.fromCharCode(0xb7);

const miaRef = { id: "u9", username: "mia", displayName: "Mia", avatarUrl: null };
const mia = {
  ...miaRef,
  bannerUrl: null,
  bio: "",
  links: [],
  createdAt: "2026-01-01T00:00:00Z",
  role: "user",
};
const avaRef = { id: "u1", username: "ava", displayName: "Ava", avatarUrl: null };

function summary(id: string, title: string, owner = avaRef) {
  return {
    id,
    title,
    description: "",
    tags: ["puzzle", "arcade"],
    owner,
    thumbnailUrl: null,
    plays: 3,
    ratingAvg: 0,
    ratingCount: 0,
    published: true,
    createdAt: "2026-01-02T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    favorites: 0,
    playsWeek: 2,
    lastUpdatedAt: null,
  };
}

const kiln = summary("g1", "Kiln Clash");
const moss = summary("g2", "Moss Run");

const fullGame = {
  ...kiln,
  description: "Fire away.",
  width: 320,
  height: 240,
  version: 1,
  entry: "main.js",
  playUrl: "/play/g1",
  myRating: null,
  isOwner: false,
  isFavorite: false,
  achievements: [],
  leaderboard: { order: "desc", format: "number", label: "" },
  commentSettings: { mode: "on", slowModeSecs: 0 },
};

function post(id: string, body: string, createdAt: string) {
  return {
    id,
    author: miaRef,
    body,
    attachment: null,
    createdAt,
    canDelete: true,
    path: `/p/${id}`,
    hearts: 0,
    myHeart: false,
    replyCount: 0,
    locked: false,
    pinned: false,
  };
}

const posts = [post("p2", "Newest dev log.", "2026-11-05T12:00:00.000Z"), post("p1", "Start here.", "2026-10-01T12:00:00.000Z")];

type Call = { method: string; url: string };
let calls: Call[] = [];
let root: Root | null = null;
let host: HTMLDivElement | null = null;
let probe: HTMLButtonElement | null = null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function installServer() {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      calls.push({ method, url });
      const u = new URL(url);
      const path = u.pathname;
      const page = Number(u.searchParams.get("page") ?? 1);
      const perPage = Number(u.searchParams.get("perPage") ?? 24);
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return json(mia);
      if (path === "/api/notifications/unread-count") return json({ unread: 0, latestAt: null, pollAfterSecs: 60 });
      if (path === "/api/games" && method === "GET") return json({ items: [kiln, moss], total: 50, page, perPage });
      if (path === "/api/games/g1" && method === "GET") return json(fullGame);
      if (path === "/api/games/g1/posts") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/tags/puzzle/collections") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/tags") return json([{ tag: "puzzle", count: 2 }]);
      if (path === "/api/creators/spotlight") return json({ day: "2026-12-11", creator: null, games: [] });
      if (path === "/api/creators") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/collections") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/users/mia") {
        return json({
          user: mia,
          games: [],
          gamesTotal: 0,
          followers: 0,
          following: 0,
          isFollowing: false,
          stats: { plays: 0, achievements: 0, screenshots: 0, collections: 0, posts: 2 },
          pinnedPost: null,
        });
      }
      if (path === "/api/users/mia/posts") return json({ items: posts, total: 2, page: 1, perPage });
      if (path === "/api/users/mia/screenshots") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/users/mia/collections") return json({ items: [], total: 0, page: 1, perPage });
      return json({ error: { code: "not_found", message: "Not found" } }, 404);
    }),
  );
}

/** Lets real time pass inside act (the routine's MutationObserver, the 100 ms announcement timer, data loads). */
async function tick(ms = 10) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function settle(ms = 300) {
  const end = Date.now() + ms;
  while (Date.now() < end) await tick(20);
}

async function waitFor<T>(get: () => T | null | undefined | false, what: string, timeoutMs = 3000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await tick(10);
  }
}

async function mount(hash: string) {
  window.location.hash = hash;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<App />));
  await tick();
}

/** Sets the hash the way the native menu does (a POP through `hashchange`/`popstate`). */
async function setHash(route: string) {
  await act(async () => {
    window.location.hash = route;
  });
}

async function menuEvent(payload: string) {
  const menu = await waitFor(() => m.menu, "app-menu listener");
  await act(async () => menu({ payload }));
}

const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const mainH1 = () => document.querySelector<HTMLElement>("#pf-main h1");
const announcer = () => document.getElementById("pf-route-announcer");
const requests = (path: string) => calls.filter((c) => c.method === "GET" && new URL(c.url).pathname === path).map((c) => c.url);
const count = (s: string, needle: string) => s.split(needle).length - 1;

/** A focusable element outside the app, so "focus did not move" is observable. */
function focusProbe(): HTMLButtonElement {
  probe = document.createElement("button");
  probe.type = "button";
  probe.textContent = "probe";
  document.body.appendChild(probe);
  probe.focus();
  return probe;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem(SERVER_STORAGE_KEY, SERVER);
  localStorage.setItem("webgame.token", "tok");
  m.isTauri.mockReturnValue(true);
  m.menu = null;
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  Element.prototype.scrollIntoView = function () {};
  installServer();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  probe?.remove();
  probe = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  localStorage.clear();
  window.location.hash = "";
});

describe.skipIf(!HAS_F048_UI)("F048 desktop: route focus through the hash router (needs the F048 @webgame/ui build)", () => {
  it("opening the window on #/games/g1 leaves focus where it was and announces nothing", async () => {
    const p = focusProbe();
    await mount("#/games/g1");
    await waitFor(() => text(mainH1()) === "Kiln Clash", "game h1");
    expect(requests("/api/games/g1")).toContain(`${SERVER}/api/games/g1`);
    await settle();
    expect(document.activeElement).toBe(p);
    expect(mainH1()?.hasAttribute("tabindex")).toBe(false);
    const live = announcer();
    expect(live).not.toBeNull();
    expect(live!.getAttribute("role")).toBe("status");
    expect(live!.getAttribute("aria-live")).toBe("polite");
    expect(live!.getAttribute("aria-atomic")).toBe("true");
    expect(text(live)).toBe("");
  });

  it("opening the window on #/ leaves focus where it was", async () => {
    const p = focusProbe();
    await mount("#/");
    await waitFor(() => document.getElementById("pf-main"), "#pf-main");
    await settle();
    expect(document.activeElement).toBe(p);
    expect(text(announcer())).toBe("");
  });

  it("the native menu 'browse' sets the hash and focuses the Browse h1; a focused heading is not announced", async () => {
    focusProbe();
    await mount("#/games/g1");
    await waitFor(() => text(mainH1()) === "Kiln Clash", "game h1");

    await menuEvent("browse");
    expect(window.location.hash).toBe("#/browse");
    const h1 = await waitFor(() => {
      const h = mainH1();
      return h && document.activeElement === h ? h : null;
    }, "focus on the Browse h1");
    expect(h1.id).toBe("pf-browse-title");
    expect(text(h1)).toMatch(/^Browse games\b/);
    expect(h1.getAttribute("tabindex")).toBe("-1");
    expect(requests("/api/games").every((u) => new URL(u).origin === SERVER)).toBe(true);

    await settle();
    expect(document.activeElement).toBe(h1);
    expect(text(announcer())).toBe("");
  });

  it("the native menu 'creators' focuses the h1 Creators", async () => {
    focusProbe();
    await mount("#/games/g1");
    await waitFor(() => text(mainH1()) === "Kiln Clash", "game h1");

    await menuEvent("creators");
    expect(window.location.hash).toBe("#/creators");
    const h1 = await waitFor(() => (document.activeElement === mainH1() ? mainH1() : null), "focus on the Creators h1");
    expect(text(h1)).toBe("Creators");
    await settle();
    expect(text(announcer())).toBe("");
  });

  it("the native menu 'browse' after an in-app link click focuses the Browse h1", async () => {
    await mount("#/games/g1");
    const chip = await waitFor(
      () => Array.from(document.querySelectorAll<HTMLAnchorElement>("main a.pf-chip")).find((a) => text(a) === "#puzzle"),
      "#puzzle chip",
    );
    await act(async () => chip.click());
    await waitFor(() => text(mainH1()) === "#puzzle" && document.activeElement === mainH1(), "focus on the #puzzle h1");

    await menuEvent("browse");
    expect(window.location.hash).toBe("#/browse");
    const h1 = await waitFor(() => {
      const h = mainH1();
      return h && h.id === "pf-browse-title" && document.activeElement === h ? h : null;
    }, "focus on the Browse h1");
    await settle();
    expect(document.activeElement).toBe(h1);
    expect(text(announcer())).toBe("");
  });

  it("two native menu navigations in a row each focus the new page's h1", async () => {
    await mount("#/games/g1");
    const chip = await waitFor(
      () => Array.from(document.querySelectorAll<HTMLAnchorElement>("main a.pf-chip")).find((a) => text(a) === "#puzzle"),
      "#puzzle chip",
    );
    await act(async () => chip.click());
    await waitFor(() => text(mainH1()) === "#puzzle" && document.activeElement === mainH1(), "focus on the #puzzle h1");

    await menuEvent("browse");
    await waitFor(() => mainH1()?.id === "pf-browse-title" && document.activeElement === mainH1(), "focus on the Browse h1");
    await menuEvent("creators");
    expect(window.location.hash).toBe("#/creators");
    await waitFor(() => text(mainH1()) === "Creators" && document.activeElement === mainH1(), "focus on the Creators h1");
  });

  it("clicking an in-app hash link (the #puzzle chip) focuses the tag page's h1", async () => {
    await mount("#/games/g1");
    const chip = await waitFor(
      () => Array.from(document.querySelectorAll<HTMLAnchorElement>("main a.pf-chip")).find((a) => text(a) === "#puzzle"),
      "#puzzle chip",
    );
    expect(chip.getAttribute("href")).toBe("#/tags/puzzle");
    chip.focus();
    await act(async () => chip.click());
    await waitFor(() => window.location.hash === "#/tags/puzzle", "tag route");
    const h1 = await waitFor(() => {
      const h = mainH1();
      return h && text(h) === "#puzzle" && document.activeElement === h ? h : null;
    }, "focus on the #puzzle h1");
    expect(chip.isConnected).toBe(false);
    await settle();
    expect(document.activeElement).toBe(h1);
    expect(text(announcer())).toBe("");
  });

  it("a query-only change (#/browse -> #/browse?page=2) does not run the routine", async () => {
    await mount("#/browse");
    const h1 = await waitFor(() => (text(mainH1()).startsWith("Browse games") ? mainH1() : null), "Browse h1");
    const toggle = await waitFor(
      () =>
        Array.from(document.querySelectorAll<HTMLButtonElement>('#pf-main [aria-label="Sort games"] button')).find(
          (b) => text(b) === "Trending",
        ),
      "Trending sort toggle",
    );
    toggle.focus();
    // A PUSH (query-only) arms the routine, so the hash change below is a counting navigation of kind "none".
    await act(async () => toggle.click());
    await waitFor(() => window.location.hash === "#/browse?sort=trending", "sort=trending");
    await settle();
    expect(document.activeElement).toBe(toggle);

    await setHash("/browse?page=2");
    await waitFor(
      () => requests("/api/games").some((u) => new URL(u).searchParams.get("page") === "2"),
      "page 2 request",
    );
    await settle();
    expect(window.location.hash).toBe("#/browse?page=2");
    expect(mainH1()).toBe(h1); // same page instance: the outlet key is the pathname
    expect(document.activeElement).toBe(toggle);
    expect(text(announcer())).toBe("");
  });

  it("#/help?topic=controls from another page keeps the topic focus (opt-out) and announces Help", async () => {
    await mount("#/games/g1");
    const chip = await waitFor(
      () => Array.from(document.querySelectorAll<HTMLAnchorElement>("main a.pf-chip")).find((a) => text(a) === "#puzzle"),
      "#puzzle chip",
    );
    // A link click first (PUSH), so the hash change below has a location key of its own (see the menu tests).
    await act(async () => chip.click());
    await waitFor(() => text(mainH1()) === "#puzzle" && document.activeElement === mainH1(), "focus on the #puzzle h1");

    await setHash("/help?topic=controls");
    const h2 = await waitFor(() => {
      const el = document.getElementById("help-controls");
      return el && document.activeElement === el ? el : null;
    }, "focus on #help-controls");
    expect(h2.tagName).toBe("H2");
    expect(text(h2)).toBe("Controls and gamepads");
    await waitFor(() => text(announcer()) === "Help", "announcement Help");
    await settle();
    expect(document.activeElement).toBe(h2);
    expect(document.activeElement).not.toBe(mainH1());
  });

  it("on #/u/mia, the Posts section link keeps focus and 'Posts · Mia' is announced", async () => {
    await mount("#/u/mia");
    const link = await waitFor(
      () =>
        Array.from(document.querySelectorAll<HTMLAnchorElement>("nav.pf-profile-tabs a")).find((a) => /^Posts\b/.test(text(a))),
      "Posts section link",
    );
    expect(link.getAttribute("href")).toBe("#/u/mia/posts");
    link.focus();
    await act(async () => link.click());
    await waitFor(() => window.location.hash === "#/u/mia/posts", "posts route");
    await waitFor(() => text(announcer()) === `Posts ${MIDDLE_DOT} Mia`, "announcement Posts · Mia");
    expect(link.isConnected).toBe(true);
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(link);
  });

  it("apps/web/index.html contains the F041 pf:meta markers once each, in order", () => {
    const start = "<!-- pf:meta -->";
    const end = "<!-- /pf:meta -->";
    expect(count(webIndexHtml, start)).toBe(1);
    expect(count(webIndexHtml, end)).toBe(1);
    expect(webIndexHtml.indexOf(start)).toBeLessThan(webIndexHtml.indexOf(end));
    const block = webIndexHtml.slice(webIndexHtml.indexOf(start), webIndexHtml.indexOf(end));
    expect(block).toContain("<title>Pixelforge Arcade</title>");
  });
});
