/**
 * F055 (saved posts) inside the desktop shell (docs/features/F055-saved-posts-and-comment-edits.md, § 4 desktop-dev
 * item 4).
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia`, with Tauri mocked (the `app-menu` listener is captured so the native menu can be driven).
 *
 * Gated on the F055 @webgame/ui build (`SavedPostsPage` exported):
 * - View → Saved posts (`app-menu` event `"saved"`) from `#/` sets `#/me/saved`, requests
 *   `GET {server}/api/users/me/saved-posts?limit=20`, and shows the h1 `Saved posts` with the saved post's text.
 * - The account (user) menu contains `Saved posts` → `#/me/saved`, directly after `Play history`.
 * - On `#/p/p1` (post by kai, `saved: false`): `More actions for post by Kai` → `Save post by Kai` sends
 *   `PUT {server}/api/posts/p1/save`, shows the toast `Post saved`, and the reopened menu offers `Unsave post`.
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

/** True once the built @webgame/ui contains F055 (the Saved posts page). */
const HAS_F055_UI = "SavedPostsPage" in ui;
const SERVER = "http://192.168.1.5:8080";
const MORE_POST = "More actions for post by Kai";

const miaRef = { id: "u9", username: "mia", displayName: "Mia", avatarUrl: null };
const mia = { ...miaRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-01-01T00:00:00Z", role: "user" };
const kaiRef = { id: "u3", username: "kai", displayName: "Kai", avatarUrl: null };

const p1 = {
  id: "p1",
  author: kaiRef,
  body: "Kai's level editor tips.",
  attachment: null,
  createdAt: "2026-12-01T12:00:00.000Z",
  canDelete: false,
  path: "/p/p1",
  hearts: 0,
  myHeart: false,
  replyCount: 0,
  locked: false,
  pinned: false,
  images: [],
  mentions: [],
  notificationsMuted: false,
  saved: false,
};

const settings = {
  comments: true,
  replies: true,
  hearts: true,
  follows: true,
  newGames: true,
  pins: true,
  collections: true,
  screenshots: true,
  postReplies: true,
  postHearts: true,
  mentions: true,
};

type Call = { method: string; url: string };
let calls: Call[] = [];
let saved = false;
let root: Root | null = null;
let host: HTMLDivElement | null = null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function installServer() {
  calls = [];
  saved = false;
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
      const empty = { items: [], total: 0, page, perPage };
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return json(mia);
      if (path === "/api/notifications/unread-count") return json({ unread: 0, latestAt: null, pollAfterSecs: 60 });
      if (path === "/api/notifications/settings") return json(settings);
      if (path === "/api/notifications/mutes") return json({ items: [], total: 0 });
      if (path === "/api/users/me/blocks/ids") return json({ ids: [] });
      if (path === "/api/users/me/blocks") return json(empty);
      if (path === "/api/users/me/saved-posts" && method === "GET")
        return json({ items: [{ post: { ...p1, saved: true }, savedAt: "2026-12-20T09:00:00.000Z" }], nextCursor: null });
      if (path === "/api/posts/p1" && method === "GET") return json({ ...p1, saved });
      if (path === "/api/posts/p1/replies" && method === "GET") return json({ items: [], total: 0, page: 1, perPage: 200 });
      if (path === "/api/posts/p1/save" && method === "PUT") {
        saved = true;
        return json({ saved: true });
      }
      if (path === "/api/posts/p1/save" && method === "DELETE") {
        saved = false;
        return json({ saved: false });
      }
      if (path === "/api/users/me/history") return json(empty);
      if (path === "/api/users/me/collections") return json([]);
      if (path === "/api/creators/spotlight") return json({ day: "2026-12-22", creator: null, games: [] });
      if (path === "/api/tags") return json([]);
      if (path === "/api/games" || path === "/api/collections" || path === "/api/creators") return json(empty);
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
const byLabel = (label: string, scope: ParentNode = document) =>
  scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const menuItems = (menu: ParentNode) => Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
const requests = (path: string, method = "GET") =>
  calls.filter((c) => c.method === method && new URL(c.url).pathname === path).map((c) => c.url);

/** Opens the item's More actions menu (F056). */
async function openItemMenu(label: string, scope: ParentNode = document) {
  const btn = scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (btn) await act(async () => btn.click());
}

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

describe.skipIf(!HAS_F055_UI)("F055 desktop: saved posts (needs the F055 @webgame/ui build)", () => {
  it("View → Saved posts from #/ opens #/me/saved and loads it from the configured server", async () => {
    await mount("#/");
    const menu = await waitFor(() => m.menu, "app-menu listener");
    await act(async () => menu({ payload: "saved" }));
    expect(window.location.hash).toBe("#/me/saved");
    await waitFor(() => text(document.querySelector("main h1")) === "Saved posts", "Saved posts h1");
    await waitFor(
      () => requests("/api/users/me/saved-posts").includes(`${SERVER}/api/users/me/saved-posts?limit=20`),
      "saved-posts request",
    );
    await waitFor(() => text(document.querySelector("main")).includes("Kai's level editor tips."), "saved post text");
    expect(document.querySelectorAll("main article.pf-post")).toHaveLength(1);
    expectAllOnServer();
  });

  it("the account menu contains Saved posts → #/me/saved, directly after Play history", async () => {
    await mount("#/p/p1");
    const btn = await waitFor(() => document.querySelector<HTMLButtonElement>("button.pf-usermenu__btn"), "user menu button");
    await act(async () => btn.click());
    const menu = await waitFor(() => document.getElementById("pf-usermenu"), "user menu");
    const items = Array.from(menu.querySelectorAll<HTMLAnchorElement>('a[role="menuitem"]'));
    const link = items.find((a) => text(a) === "Saved posts");
    expect(link?.getAttribute("href")).toBe("#/me/saved");
    const labels = items.map((a) => text(a));
    expect(labels.indexOf("Saved posts")).toBe(labels.indexOf("Play history") + 1);
  });

  it("#/p/p1: Save post by Kai sends PUT to the configured server, toasts Post saved, and the menu then offers Unsave post", async () => {
    await mount("#/p/p1");
    const more = await waitFor(() => byLabel(MORE_POST), MORE_POST);
    const article = more.closest<HTMLElement>("article") ?? document;

    await openItemMenu(MORE_POST, article);
    const menu = await waitFor(() => article.querySelector<HTMLElement>('[role="menu"]'), "post menu");
    const save = menuItems(menu).find((b) => b.getAttribute("aria-label") === "Save post by Kai");
    expect(save).toBeDefined();
    expect(text(save)).toBe("Save post");
    expect(menuItems(menu).some((b) => text(b) === "Unsave post")).toBe(false);

    await act(async () => save!.click());
    await waitFor(() => requests("/api/posts/p1/save", "PUT").length > 0, "PUT save");
    expect(requests("/api/posts/p1/save", "PUT")).toEqual([`${SERVER}/api/posts/p1/save`]);
    expect(requests("/api/posts/p1/save", "DELETE")).toEqual([]);
    await waitFor(() => text(document.body).includes("Post saved"), "Post saved toast");

    await waitFor(() => !article.querySelector('[role="menu"]'), "menu closed");
    await openItemMenu(MORE_POST, article);
    const reopened = await waitFor(() => article.querySelector<HTMLElement>('[role="menu"]'), "reopened post menu");
    const unsave = menuItems(reopened).find((b) => text(b) === "Unsave post");
    expect(unsave?.getAttribute("aria-label")).toBe("Unsave post by Kai");
    expect(menuItems(reopened).some((b) => text(b) === "Save post")).toBe(false);
    expectAllOnServer();
  });
});
