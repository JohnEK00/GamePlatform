/**
 * F051 + F047 (share a screenshot as a post; curated home picks) inside the desktop shell
 * (docs/features/F051-screenshot-posts-and-home-picks.md, § 4 desktop-dev). Verification only: no desktop source changes.
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia` (or an admin), with Tauri mocked.
 *
 * Gated on the F051 @webgame/ui build (`HomePicksPage` exported):
 * - The home page requests `GET {server}/api/home/featured` and shows `Staff pick` on the mocked pick.
 * - On `#/u/mia/posts?screenshot=s1`: the composer sends `POST {server}/api/post-images/from-screenshot` with the JSON
 *   body `{"screenshotId":"s1"}`, the hash loses `screenshot` (replace, no extra history entry), and the tile shows the
 *   mocked `thumbUrl` resolved against the server.
 * - Signed in as an admin, `#/admin/home-picks` loads `GET {server}/api/admin/home-picks` and shows the h1 `Home picks`
 *   with the mocked pick's title.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  invoke: vi.fn(async (_cmd: string, _args?: unknown) => undefined as unknown),
  isTauri: vi.fn(() => true),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: m.invoke, isTauri: m.isTauri }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import * as ui from "@webgame/ui";
import { App } from "../App";
import { SERVER_STORAGE_KEY } from "../server";

/** True once the built @webgame/ui contains F051/F047 (the Home picks page). */
const HAS_F051_UI = "HomePicksPage" in ui;
const SERVER = "http://192.168.1.5:8080";

const miaRef = { id: "u9", username: "mia", displayName: "Mia", avatarUrl: null };
const mia = { ...miaRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-01-01T00:00:00Z", role: "user" };
const rootRef = { id: "u1", username: "root", displayName: "Root", avatarUrl: null };
const rootUser = { ...rootRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-01-01T00:00:00Z", role: "admin" };
const avaRef = { id: "u3", username: "ava", displayName: "Ava", avatarUrl: null };

const game = (id: string, title: string) => ({
  id,
  title,
  description: "",
  tags: ["arcade"],
  owner: avaRef,
  thumbnailUrl: null,
  plays: 3,
  ratingAvg: 0,
  ratingCount: 0,
  published: true,
  createdAt: "2026-01-02T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
  favorites: 0,
  playsWeek: 2,
  lastUpdatedAt: "2026-11-02T00:00:00Z",
});

const PICK_TITLE = "Lantern Link";
const TOP_TITLE = "Star Hop";
const pickGame = game("g7", PICK_TITLE);
const topGame = game("g1", TOP_TITLE);

/** The pending post image the server copies from screenshot `s1`. */
const SHOT_IMAGE = {
  id: "0b7c4f0e-8f2a-4e4b-9a57-0c1f2d3e4f5a",
  imageUrl: "/api/post-images/0b7c4f0e-8f2a-4e4b-9a57-0c1f2d3e4f5a",
  thumbUrl: "/api/post-images/0b7c4f0e-8f2a-4e4b-9a57-0c1f2d3e4f5a/thumb",
  width: 640,
  height: 360,
  expiresAt: "2026-12-24T12:00:00.000Z",
  alt: "",
  gameId: null,
};

const profile = (user: typeof mia) => ({
  user,
  games: [],
  gamesTotal: 0,
  followers: 0,
  following: 0,
  isFollowing: false,
  stats: { plays: 0, achievements: 0, screenshots: 1, collections: 0, posts: 0 },
  pinnedPost: null,
  blocked: false,
});

type Call = { method: string; url: string; body: string | null };
let calls: Call[] = [];
let me: typeof mia = mia;
let root: Root | null = null;
let host: HTMLDivElement | null = null;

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
      calls.push({ method, url, body: typeof init?.body === "string" ? init.body : null });
      const u = new URL(url);
      const path = u.pathname;
      const page = Number(u.searchParams.get("page") ?? 1);
      const perPage = Number(u.searchParams.get("perPage") ?? 24);
      const empty = { items: [], total: 0, page, perPage };
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return json(me);
      if (path === "/api/notifications/unread-count") return json({ unread: 0, latestAt: null, pollAfterSecs: 60 });
      if (path === "/api/users/me/blocks/ids") return json({ ids: [] });
      if (path === "/api/home/featured" && method === "GET") {
        return json({ items: [{ game: pickGame, source: "pick" }, { game: topGame, source: "topRated" }] });
      }
      if (path === "/api/admin/home-picks" && method === "GET") {
        if (me.role !== "admin") return json({ error: { code: "forbidden", message: "Forbidden" } }, 403);
        return json({
          items: [{ game: pickGame, position: 0, visible: true, pickedAt: "2026-12-20T09:00:00.000Z", pickedBy: rootRef }],
        });
      }
      if (path === "/api/post-images/from-screenshot" && method === "POST") return json(SHOT_IMAGE, 201);
      if (path === "/api/users/mia") return json(profile(mia));
      if (/^\/api\/users\/mia\/(posts|screenshots|collections|games)$/.test(path)) return json(empty);
      if (path === "/api/users/me/collections") return json([]);
      if (path === "/api/tags") return json([{ tag: "arcade", count: 1 }]);
      if (path === "/api/games") return json({ items: [topGame], total: 1, page: 1, perPage });
      if (path === "/api/collections" || path === "/api/creators") return json(empty);
      return json({ error: { code: "not_found", message: "Not found" } }, 404);
    }),
  );
}

async function tick(ms = 10) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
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

const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const requests = (path: string, method = "GET") =>
  calls.filter((c) => c.method === method && new URL(c.url).pathname === path);

/** Every fetch went to the configured server (nothing relative, nothing to the app origin). */
function expectAllOnServer() {
  expect(calls.length).toBeGreaterThan(0);
  for (const c of calls) expect(new URL(c.url).origin, c.url).toBe(SERVER);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem(SERVER_STORAGE_KEY, SERVER);
  localStorage.setItem("webgame.token", "tok");
  me = mia;
  m.isTauri.mockReturnValue(true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  Element.prototype.scrollIntoView = function () {};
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

describe.skipIf(!HAS_F051_UI)("F051 desktop: screenshot posts and home picks (needs the F051 @webgame/ui build)", () => {
  it("home: Featured comes from GET {server}/api/home/featured and marks the pick as Staff pick", async () => {
    await mount("#/");
    const section = await waitFor(() => document.querySelector<HTMLElement>("main section.pf-featured"), "Featured");
    await waitFor(() => section.querySelector(".pf-featured__hero h3"), "Featured hero");
    expect(requests("/api/home/featured").map((c) => c.url)).toEqual([`${SERVER}/api/home/featured`]);
    // The new endpoint answered: no fallback to the top-rated list for Featured.
    expect(requests("/api/games").some((c) => new URL(c.url).searchParams.get("sort") === "top" && new URL(c.url).searchParams.get("perPage") === "4")).toBe(false);

    const hero = section.querySelector<HTMLAnchorElement>("a.pf-featured__hero")!;
    expect(text(hero.querySelector("h3"))).toBe(PICK_TITLE);
    expect(hero.getAttribute("href")).toBe("#/games/g7");
    const badge = hero.querySelector(".pf-badge.pf-badge--pick");
    expect(text(badge)).toBe("Staff pick");

    const side = Array.from(section.querySelectorAll<HTMLAnchorElement>("a.pf-featured__item"));
    expect(side.map((a) => text(a.querySelector("strong")))).toEqual([TOP_TITLE]);
    // A top-rated side item has no badge.
    expect(side[0].querySelector(".pf-badge")).toBeNull();
    expect(section.querySelectorAll(".pf-badge--pick")).toHaveLength(1);
    expectAllOnServer();
  });

  it("#/u/mia/posts?screenshot=s1: copies the screenshot on the server, drops the param, shows the server thumbnail", async () => {
    // Land on the shared URL first, so the baseline already counts its own history entry (mount's identical hash
    // assignment adds none).
    window.location.hash = "#/u/mia/posts?screenshot=s1";
    const historyLength = window.history.length;
    await mount("#/u/mia/posts?screenshot=s1");

    await waitFor(() => requests("/api/post-images/from-screenshot", "POST").length > 0, "from-screenshot request");
    const shares = requests("/api/post-images/from-screenshot", "POST");
    expect(shares.map((c) => c.url)).toEqual([`${SERVER}/api/post-images/from-screenshot`]);
    expect(JSON.parse(shares[0].body ?? "null")).toEqual({ screenshotId: "s1" });

    // The param is consumed with replace: the hash loses it and no history entry is added.
    await waitFor(() => window.location.hash === "#/u/mia/posts", "hash without screenshot");
    expect(window.history.length).toBe(historyLength);

    const form = await waitFor(() => document.querySelector<HTMLFormElement>("form.pf-post-composer"), "composer");
    const tile = await waitFor(
      () => form.querySelector<HTMLLIElement>('ul.pf-post-composer__images > li.pf-post-composer__image[data-state="ready"]'),
      "ready screenshot tile",
    );
    expect(form.querySelectorAll("li.pf-post-composer__image")).toHaveLength(1);
    expect(tile.querySelector("img")?.getAttribute("src")).toBe(`${SERVER}${SHOT_IMAGE.thumbUrl}`);
    expectAllOnServer();
  });

  it("#/admin/home-picks as an admin: the Home picks page loads the picks from the configured server", async () => {
    me = rootUser;
    await mount("#/admin/home-picks");
    const h1 = await waitFor(
      () => Array.from(document.querySelectorAll<HTMLHeadingElement>("main h1")).find((h) => text(h) === "Home picks"),
      "Home picks h1",
    );
    expect(h1).toBeTruthy();
    const rows = await waitFor(() => {
      const r = Array.from(document.querySelectorAll<HTMLElement>("ol.pf-home-picks > li.pf-home-picks__row[data-pick-id]"));
      return r.length ? r : null;
    }, "pick rows");
    expect(rows).toHaveLength(1);
    const link = rows[0].querySelector<HTMLAnchorElement>("a.pf-home-picks__title")!;
    expect(text(link)).toBe(PICK_TITLE);
    expect(link.getAttribute("href")).toBe("#/games/g7");
    expect(text(rows[0])).toContain("by @root");
    expect(requests("/api/admin/home-picks").map((c) => c.url)).toEqual([`${SERVER}/api/admin/home-picks`]);
    expectAllOnServer();
  });
});
