/**
 * F036 (tag pages, with F045 pinned posts) inside the desktop shell: the real `App` (HashRouter, the
 * user-configured server) against a mocked server, signed in as `mia`
 * (docs/features/F036-tag-pages-and-pinned-posts.md, § 0.13 and § 4 desktop-dev). No menu changes.
 *
 * Gated on the F036 @webgame/ui build (`TagPage` exported):
 * - `#/tags/puzzle` requests `GET {server}/api/games?tag=puzzle&sort=new&page=1&perPage=24` and
 *   `GET {server}/api/tags/puzzle/collections?page=1&perPage=6`, and shows the h1 `#puzzle`, the breadcrumb
 *   `Tags` → `#/search?type=tags` and the h2 `Collections with #puzzle games`.
 * - `#/tags/Puzzle` ends at `#/tags/puzzle`.
 * - On `#/games/g1`, the tag chip `#puzzle` links to `#/tags/puzzle`.
 * - On `#/u/mia/posts` with a `pinnedPost`, the pinned card comes first with `Pinned`; pressing `Unpin` sends
 *   `DELETE {server}/api/posts/{id}/pin`. With F056, `Pin to profile` and `Unpin` are found by opening each card's
 *   `More actions for post by Mia` menu first.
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

/** True once the built @webgame/ui contains the F036 tag page (and with it the F045 pin controls). */
const HAS_F036_UI = "TagPage" in ui;
const SERVER = "http://192.168.1.5:8080";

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

const collection = {
  id: "c1",
  title: "Brain teasers",
  description: "",
  visibility: "public",
  owner: avaRef,
  gameCount: 2,
  coverUrls: [],
  createdAt: "2026-02-01T00:00:00Z",
  updatedAt: "2026-02-01T00:00:00Z",
  path: "/c/c1",
};

function post(id: string, body: string, createdAt: string, pinned = false) {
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
    pinned,
  };
}

const newer = post("p2", "Newest dev log.", "2026-11-05T12:00:00.000Z");
const older = post("p1", "Start here.", "2026-10-01T12:00:00.000Z", true);

type Call = { method: string; url: string };
let calls: Call[] = [];
let pinnedId: string | null = null;
let root: Root | null = null;
let host: HTMLDivElement | null = null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function installServer() {
  calls = [];
  pinnedId = "p1";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      calls.push({ method, url });
      const u = new URL(url);
      const path = u.pathname;
      const perPage = Number(u.searchParams.get("perPage") ?? 24);
      const withPin = (p: ReturnType<typeof post>) => ({ ...p, pinned: p.id === pinnedId });
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return json(mia);
      if (path === "/api/notifications/unread-count") return json({ unread: 0, latestAt: null, pollAfterSecs: 60 });
      if (path === "/api/games" && method === "GET") return json({ items: [kiln, moss], total: 2, page: 1, perPage });
      if (path === "/api/games/g1" && method === "GET") return json(fullGame);
      if (path === "/api/games/g1/posts") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/tags/puzzle/collections") return json({ items: [collection], total: 1, page: 1, perPage });
      if (path === "/api/tags") return json([{ tag: "puzzle", count: 2 }]);
      if (path === "/api/creators/spotlight") return json({ day: "2026-12-11", creator: null, games: [] });
      if (path === "/api/collections") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/users/mia") {
        const pinnedPost = pinnedId === "p1" ? withPin(older) : pinnedId === "p2" ? withPin(newer) : null;
        return json({
          user: mia,
          games: [],
          gamesTotal: 0,
          followers: 0,
          following: 0,
          isFollowing: false,
          stats: { plays: 0, achievements: 0, screenshots: 0, collections: 0, posts: 2 },
          pinnedPost,
        });
      }
      if (path === "/api/users/mia/posts") return json({ items: [withPin(newer), withPin(older)], total: 2, page: 1, perPage });
      if (path === "/api/users/mia/screenshots") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/users/mia/collections") return json({ items: [], total: 0, page: 1, perPage });
      const pin = /^\/api\/posts\/([^/]+)\/pin$/.exec(path);
      if (pin) {
        const id = decodeURIComponent(pin[1]);
        const p = id === "p1" ? older : newer;
        if (method === "PUT") pinnedId = id;
        if (method === "DELETE" && pinnedId === id) pinnedId = null;
        return json(withPin(p));
      }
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
const postCards = () => Array.from(document.querySelectorAll<HTMLElement>("main article.pf-post"));
const buttonIn = (el: Element, label: string) =>
  Array.from(el.querySelectorAll<HTMLButtonElement>("button")).find((b) => text(b) === label);

/** True once the built @webgame/ui contains F056 (the item actions menu). */
const HAS_F056_UI = "ItemMenu" in ui;
/** Opens the item's More actions menu when the built UI has F056; a no-op otherwise (the controls are inline). */
async function openItemMenu(label: string, scope: ParentNode = document) {
  const btn = scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (btn) await act(async () => btn.click());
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  localStorage.clear();
  window.location.hash = "";
});

describe.skipIf(!HAS_F036_UI)("F036 desktop: tag pages (needs the F036 @webgame/ui build)", () => {
  it("#/tags/puzzle requests the games and collections from the configured server and shows the header", async () => {
    await mount("#/tags/puzzle");
    const h2 = await waitFor(() => document.querySelector<HTMLElement>("h2#pf-tag-collections-title"), "collections section");
    expect(requests("/api/games")).toContain(`${SERVER}/api/games?tag=puzzle&sort=new&page=1&perPage=24`);
    expect(requests("/api/tags/puzzle/collections")).toContain(`${SERVER}/api/tags/puzzle/collections?page=1&perPage=6`);
    expect(
      calls
        .filter((c) => {
          const p = new URL(c.url).pathname;
          return p === "/api/games" || p.startsWith("/api/tags/");
        })
        .every((c) => new URL(c.url).origin === SERVER),
    ).toBe(true);

    expect(text(document.querySelector("main h1"))).toBe("#puzzle");
    const crumbs = document.querySelector<HTMLElement>('main nav[aria-label="Breadcrumb"]');
    const tagsLink = Array.from(crumbs?.querySelectorAll<HTMLAnchorElement>("a") ?? []).find((a) => text(a) === "Tags");
    expect(tagsLink?.getAttribute("href")).toBe("#/search?type=tags");

    expect(h2.closest("section")?.classList.contains("pf-tag-collections")).toBe(true);
    expect(text(h2)).toMatch(/^Collections with #puzzle games\b/);
  });

  it("#/tags/Puzzle is replaced by the canonical #/tags/puzzle", async () => {
    await mount("#/tags/Puzzle");
    await waitFor(() => window.location.hash === "#/tags/puzzle", "canonical redirect");
    await waitFor(() => text(document.querySelector("main h1")) === "#puzzle", "h1 #puzzle");
    expect(requests("/api/games").every((u) => new URL(u).searchParams.get("tag") === "puzzle")).toBe(true);
  });

  it("a game page's #puzzle tag chip links to #/tags/puzzle", async () => {
    await mount("#/games/g1");
    const chip = await waitFor(
      () => Array.from(document.querySelectorAll<HTMLAnchorElement>("main a.pf-chip")).find((a) => text(a) === "#puzzle"),
      "#puzzle chip",
    );
    expect(chip.getAttribute("href")).toBe("#/tags/puzzle");
  });
});

describe.skipIf(!HAS_F036_UI)("F036 desktop: pinned post (needs the F036 @webgame/ui build)", () => {
  it("#/u/mia/posts shows the pinned post first with Pinned, and Unpin sends DELETE {server}/api/posts/p1/pin", async () => {
    await mount("#/u/mia/posts");
    await waitFor(() => postCards().length >= 2, "post cards");

    const cards = postCards();
    expect(cards).toHaveLength(2);
    expect(cards[0].getAttribute("data-post-id")).toBe("p1");
    expect(cards[0].classList.contains("pf-post--pinned")).toBe(true);
    expect(text(cards[0].querySelector(".pf-post__pinned"))).toMatch(/Pinned$/);
    expect(cards[1].getAttribute("data-post-id")).toBe("p2");
    expect(cards[1].querySelector(".pf-post__pinned")).toBeNull();

    // F056: Pin to profile / Unpin live in each card's More actions menu (one open menu at a time).
    await openItemMenu("More actions for post by Mia", cards[1]);
    expect(buttonIn(cards[1], "Pin to profile")).toBeDefined();
    await openItemMenu("More actions for post by Mia", cards[0]);
    if (HAS_F056_UI) expect(cards[1].querySelector('[role="menu"]')).toBeNull();
    const unpin = buttonIn(cards[0], "Unpin");
    expect(unpin).toBeDefined();

    await act(async () => unpin!.click());
    await waitFor(() => requests("/api/posts/p1/pin", "DELETE").length > 0, "DELETE pin request");
    expect(requests("/api/posts/p1/pin", "DELETE")).toEqual([`${SERVER}/api/posts/p1/pin`]);
    await waitFor(() => !document.querySelector("main .pf-post__pinned"), "Pinned label gone");
  });
});
