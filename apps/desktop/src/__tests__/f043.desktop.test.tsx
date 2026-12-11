/**
 * F043 (continue playing and play history, with F044 posts on game pages) inside the desktop shell: the real `App`
 * (HashRouter, the user-configured server) against a mocked server, signed in as `mia`
 * (docs/features/F043-continue-playing-and-game-posts.md, § 0.13 and § 4 desktop-dev).
 *
 * Always run (no UI build needed):
 * - View → Play History (`app-menu` event `"history"`) sets `#/me/history` from another route.
 *
 * Gated on the F043 @webgame/ui build (`PlayHistoryPage` exported):
 * - `#/` requests `GET {server}/api/users/me/history?page=1&perPage=4` and shows the h2 `Continue playing`, a card
 *   with `Played …` linking to the game, and `Play history →` → `#/me/history`.
 * - `#/me/history` requests `GET {server}/api/users/me/history?page=1&perPage=24`; pressing
 *   `Remove Kiln Clash from play history` sends `DELETE {server}/api/users/me/history/g1` and removes the card.
 * - `#/games/g1` requests `GET {server}/api/games/g1/posts?page=1&perPage=5` and shows `Posts about this game`, with
 *   a `Creator` badge on the owner's post only.
 * - The account (user) menu contains `Play history` → `#/me/history`.
 * - View → Play History loads the page (h1 `Play history`) and its request on the configured server.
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
import { App } from "../App";
import { SERVER_STORAGE_KEY } from "../server";

/** True once the built @webgame/ui contains the F043 play history page (and with it the shelf and posts). */
const HAS_F043_UI = "PlayHistoryPage" in ui;
const SERVER = "http://192.168.1.5:8080";
const DAY = 86_400_000;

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

const avaRef = { id: "u1", username: "ava", displayName: "Ava", avatarUrl: null };
const boRef = { id: "u2", username: "bo", displayName: "Bo", avatarUrl: null };

function summary(id: string, title: string) {
  return {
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
    lastUpdatedAt: "2026-11-02T00:00:00.000Z",
  };
}

const kiln = summary("g1", "Kiln Clash");
const moss = summary("g2", "Moss Run");

const fullGame = {
  ...kiln,
  description: "Fire away.",
  width: 320,
  height: 240,
  version: 2,
  entry: "main.js",
  playUrl: "/play/g1",
  myRating: null,
  isOwner: false,
  isFavorite: false,
  achievements: [],
  leaderboard: { order: "desc", format: "number", label: "" },
  commentSettings: { mode: "on", slowModeSecs: 0 },
};

function post(id: string, author: typeof avaRef, body: string) {
  return {
    id,
    author,
    body,
    attachment: { type: "game", game: kiln, collection: null },
    createdAt: "2026-11-01T12:00:00.000Z",
    canDelete: false,
    path: `/p/${id}`,
    hearts: 0,
    myHeart: false,
    replyCount: 0,
    locked: false,
  };
}

const posts = [post("p1", avaRef, "Version 2 is out."), post("p2", boRef, "Loving the new boss.")];

type Call = { method: string; url: string };
let calls: Call[] = [];
let history: Array<{ game: typeof kiln; lastPlayedAt: string; updatedSincePlayed: boolean }> = [];
let root: Root | null = null;
let host: HTMLDivElement | null = null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function installServer() {
  calls = [];
  const now = Date.now();
  history = [
    { game: kiln, lastPlayedAt: new Date(now - 2 * DAY).toISOString(), updatedSincePlayed: true },
    { game: moss, lastPlayedAt: new Date(now - 5 * DAY).toISOString(), updatedSincePlayed: false },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      calls.push({ method, url });
      const u = new URL(url);
      const path = u.pathname;
      const perPage = Number(u.searchParams.get("perPage") ?? 24);
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return json(mia);
      if (path === "/api/notifications/unread-count") return json({ unread: 0, latestAt: null, pollAfterSecs: 60 });
      if (path === "/api/users/me/history" && method === "GET") {
        const items = history.slice(0, perPage);
        return json({ items, total: history.length, page: 1, perPage });
      }
      if (path.startsWith("/api/users/me/history/") && method === "DELETE") {
        const id = decodeURIComponent(path.slice("/api/users/me/history/".length));
        history = history.filter((h) => h.game.id !== id);
        return new Response(null, { status: 204 });
      }
      if (path === "/api/games" && method === "GET") return json({ items: [kiln, moss], total: 2, page: 1, perPage });
      if (path === "/api/games/g1" && method === "GET") return json(fullGame);
      if (path === "/api/games/g1/posts" && method === "GET") return json({ items: posts, total: posts.length, page: 1, perPage });
      if (path === "/api/creators/spotlight") return json({ day: "2026-12-11", creator: null, games: [] });
      if (path === "/api/collections") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/tags") return json([{ tag: "arcade", count: 2 }]);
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

async function waitFor<T>(get: () => T | null | undefined | false, what: string): Promise<T> {
  for (let i = 0; i < 50; i++) {
    const v = get();
    if (v) return v;
    await flush(2);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const requests = (path: string, method = "GET") =>
  calls.filter((c) => c.method === method && new URL(c.url).pathname === path).map((c) => c.url);
const removeButton = (title: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="Remove ${title} from play history"]`);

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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  localStorage.clear();
  window.location.hash = "";
});

describe("F043 desktop: View → Play History", () => {
  it("the menu event 'history' sets #/me/history from another route", async () => {
    await mount("#/feed");
    const menu = await waitFor(() => m.menu, "app-menu listener");
    await act(async () => menu({ payload: "history" }));
    expect(window.location.hash).toBe("#/me/history");
  });
});

describe.skipIf(!HAS_F043_UI)("F043 desktop: play history (needs the F043 @webgame/ui build)", () => {
  it("#/ shows Continue playing from the configured server, linking to the game and to #/me/history", async () => {
    await mount("#/");
    const section = await waitFor(
      () => document.querySelector<HTMLElement>('section[aria-labelledby="pf-home-continue-title"]'),
      "Continue playing shelf",
    );
    expect(requests("/api/users/me/history")).toContain(`${SERVER}/api/users/me/history?page=1&perPage=4`);
    expect(calls.filter((c) => new URL(c.url).pathname.startsWith("/api/users/me/history")).every((c) => new URL(c.url).origin === SERVER)).toBe(true);

    const h2 = section.querySelector("h2#pf-home-continue-title");
    expect(text(h2)).toBe("Continue playing");

    const more = Array.from(section.querySelectorAll<HTMLAnchorElement>("a")).find((a) => text(a) === "Play history →");
    expect(more?.getAttribute("href")).toBe("#/me/history");

    const cards = Array.from(section.querySelectorAll<HTMLElement>(".pf-card"));
    expect(cards).toHaveLength(2);
    expect(text(cards[0].querySelector(".pf-card__played"))).toMatch(/^Played .+/);
    const links = Array.from(cards[0].querySelectorAll<HTMLAnchorElement>("a")).map((a) => a.getAttribute("href") ?? "");
    expect(links.some((href) => href.startsWith("#/") && href.includes("g1"))).toBe(true);
  });

  it("#/me/history requests perPage=24 and Remove sends DELETE for that game and drops its card", async () => {
    await mount("#/me/history");
    const btn = await waitFor(() => removeButton("Kiln Clash"), "Remove Kiln Clash button");
    expect(text(document.querySelector("main h1"))).toBe("Play history");
    expect(requests("/api/users/me/history")).toContain(`${SERVER}/api/users/me/history?page=1&perPage=24`);

    await act(async () => btn.click());
    await waitFor(() => requests("/api/users/me/history/g1", "DELETE").length > 0, "DELETE request");
    expect(requests("/api/users/me/history/g1", "DELETE")).toEqual([`${SERVER}/api/users/me/history/g1`]);
    await waitFor(() => !removeButton("Kiln Clash"), "Kiln Clash card removed");
    expect(removeButton("Moss Run")).not.toBeNull();
  });

  it("#/games/g1 requests the game's posts and marks the owner's post Creator", async () => {
    await mount("#/games/g1");
    const section = await waitFor(() => document.querySelector<HTMLElement>("section.pf-attached-posts"), "posts section");
    expect(requests("/api/games/g1/posts")).toContain(`${SERVER}/api/games/g1/posts?page=1&perPage=5`);
    expect(text(section.querySelector("h2"))).toBe("Posts about this game 2");

    const articles = Array.from(section.querySelectorAll<HTMLElement>("article.pf-post"));
    expect(articles).toHaveLength(2);
    expect(text(articles[0].querySelector(".pf-post__who .pf-badge--creator"))).toBe("Creator");
    expect(articles[1].querySelector(".pf-badge--creator")).toBeNull();
  });

  it("the account menu contains Play history → #/me/history", async () => {
    await mount("#/");
    const btn = await waitFor(() => document.querySelector<HTMLButtonElement>("button.pf-usermenu__btn"), "user menu button");
    await act(async () => btn.click());
    const menu = await waitFor(() => document.getElementById("pf-usermenu"), "user menu");
    const items = Array.from(menu.querySelectorAll<HTMLAnchorElement>('a[role="menuitem"]'));
    const link = items.find((a) => text(a) === "Play history");
    expect(link?.getAttribute("href")).toBe("#/me/history");
    const labels = items.map((a) => text(a));
    expect(labels.indexOf("Play history")).toBe(labels.indexOf("Favorites") + 1);
  });

  it("View → Play History loads the page and its request from the configured server", async () => {
    await mount("#/browse");
    const menu = await waitFor(() => m.menu, "app-menu listener");
    await act(async () => menu({ payload: "history" }));
    expect(window.location.hash).toBe("#/me/history");
    await waitFor(() => text(document.querySelector("main h1")) === "Play history", "Play history h1");
    await waitFor(
      () => requests("/api/users/me/history").includes(`${SERVER}/api/users/me/history?page=1&perPage=24`),
      "history request",
    );
  });
});
