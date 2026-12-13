/**
 * F033 (Search page, with the F036 tags index) inside the desktop shell: the real `App` (HashRouter, the
 * user-configured server) against a mocked server, signed in as `mia` (docs/features/F033-search-page.md,
 * § 0.15 and § 4 desktop-dev).
 *
 * Gated on the F033 @webgame/ui build (`SearchPage` exported):
 * - `#/search?q=ava&type=people` requests `GET {server}/api/search?q=ava` and
 *   `GET {server}/api/search/people?q=ava&page=1&perPage=24`; the row `Ava` links to `#/u/ava` and the tab
 *   `People 1` has `aria-current="page"`.
 * - The header search (`searchbox` named `Search`) submits to `#/search?q=bo&type=people` (type kept on /search).
 * - `#/tags` ends at `#/search?type=tags` and requests `GET {server}/api/search/tags?page=1&perPage=100`.
 * - The footer `Tags` link is `#/search?type=tags`.
 * - View → Search (`app-menu` event `"search"`) opens `#/search` from another route and focuses the page field
 *   (jsdom has no `matchMedia`, so the layout is wide; the field is focused on first mount only).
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

const HAS_F033_UI = "SearchPage" in ui;
const SERVER = "http://192.168.1.5:8080";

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

const ava = {
  user: { id: "u1", username: "ava", displayName: "Ava", avatarUrl: null },
  bioExcerpt: "Pixel art and platformers.",
  games: 1,
  followers: 45,
  isFollowing: false,
};

const tags = [
  { tag: "puzzle", count: 12 },
  { tag: "arcade", count: 1 },
];

let urls: string[] = [];
let root: Root | null = null;
let host: HTMLDivElement | null = null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function installServer() {
  urls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      urls.push(url);
      const u = new URL(url);
      const path = u.pathname;
      const q = u.searchParams.get("q") ?? "";
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return json(mia);
      if (path === "/api/search") return json({ q, games: 0, people: q === "ava" ? 1 : 0, collections: 0, tags: 0 });
      if (path === "/api/search/people") {
        const items = q === "ava" ? [ava] : [];
        return json({ items, total: items.length, page: 1, perPage: 24 });
      }
      if (path === "/api/search/collections") return json({ items: [], total: 0, page: 1, perPage: 24 });
      if (path === "/api/search/tags") return json({ items: tags, total: tags.length, page: 1, perPage: 100 });
      if (path === "/api/tags") return json(tags);
      if (path === "/api/notifications/unread-count") return json({ unread: 0, latestAt: null, pollAfterSecs: 60 });
      if (path === "/api/games") return json({ items: [], total: 0, page: 1, perPage: 24 });
      if (path === "/api/collections") return json({ items: [], total: 0, page: 1, perPage: 24 });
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

/** Sets an input's value the way React sees it (native setter + input event). */
function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const searchRequests = (path: string) => urls.filter((u) => new URL(u).pathname === path);
const personRows = () => Array.from(document.querySelectorAll<HTMLElement>("article.pf-person-row"));
const tabs = () => Array.from(document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Result types"] a'));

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

describe.skipIf(!HAS_F033_UI)("F033 desktop: #/search (needs the F033 @webgame/ui build)", () => {
  it("#/search?q=ava&type=people requests counts and people from the configured server", async () => {
    await mount("#/search?q=ava&type=people");
    await waitFor(() => personRows().length === 1, "person row");
    expect(searchRequests("/api/search")).toContain(`${SERVER}/api/search?q=ava`);
    expect(searchRequests("/api/search/people")).toContain(`${SERVER}/api/search/people?q=ava&page=1&perPage=24`);
    expect(urls.filter((u) => new URL(u).pathname.startsWith("/api/search")).every((u) => new URL(u).origin === SERVER)).toBe(true);

    const name = personRows()[0].querySelector<HTMLAnchorElement>(".pf-person-row__name a");
    expect(text(name)).toBe("Ava");
    expect(name?.getAttribute("href")).toBe("#/u/ava");

    const people = await waitFor(() => tabs().find((a) => text(a) === "People 1"), "People 1 tab");
    expect(people.getAttribute("aria-current")).toBe("page");
    expect(people.getAttribute("href")).toBe("#/search?q=ava&type=people");
  });

  it("the header search submits to #/search?q=..., keeping the type on /search", async () => {
    await mount("#/search?q=ava&type=people");
    await waitFor(() => personRows().length === 1, "person row");
    const input = await waitFor(() => document.querySelector<HTMLInputElement>("header #pf-search-input"), "header search");
    expect(input.closest('[role="search"]')).not.toBeNull();
    expect(text(document.querySelector('label[for="pf-search-input"]'))).toBe("Search");
    await act(async () => typeInto(input, "bo"));
    await act(async () => {
      input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(window.location.hash).toBe("#/search?q=bo&type=people");
    await waitFor(() => searchRequests("/api/search/people").includes(`${SERVER}/api/search/people?q=bo&page=1&perPage=24`), "q=bo request");
  });

  it("the header search on another route submits to #/search?q=... without a type", async () => {
    await mount("#/");
    const input = await waitFor(() => document.querySelector<HTMLInputElement>("header #pf-search-input"), "header search");
    await act(async () => typeInto(input, "ava"));
    await act(async () => {
      input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(window.location.hash).toBe("#/search?q=ava");
    await waitFor(() => searchRequests("/api/search").includes(`${SERVER}/api/search?q=ava`), "counts request");
  });

  it("#/tags redirects to #/search?type=tags and requests the tags index", async () => {
    await mount("#/tags");
    await waitFor(() => window.location.hash === "#/search?type=tags", "redirect to the Tags tab");
    await waitFor(() => document.querySelector(".pf-tag-tile"), "tag tiles");
    expect(searchRequests("/api/search/tags")).toContain(`${SERVER}/api/search/tags?page=1&perPage=100`);
    const tile = document.querySelector<HTMLAnchorElement>("a.pf-tag-tile")!;
    // F036 moved the tag tiles from /browse?tag= to the tag page.
    expect(tile.getAttribute("href")).toBe("TagPage" in ui ? "#/tags/puzzle" : "#/browse?tag=puzzle");
    expect(text(tile.querySelector(".pf-tag-tile__count"))).toBe("12 games");
  });

  it("the footer Tags link is #/search?type=tags", async () => {
    await mount("#/");
    const nav = await waitFor(() => document.querySelector<HTMLElement>('footer nav[aria-label="Footer"]'), "footer nav");
    const link = Array.from(nav.querySelectorAll<HTMLAnchorElement>("a")).find((a) => text(a) === "Tags");
    expect(link?.getAttribute("href")).toBe("#/search?type=tags");
  });
});

describe.skipIf(!HAS_F033_UI)("F033 desktop: View → Search (needs the F033 @webgame/ui build)", () => {
  it("the menu event 'search' opens #/search from another route and focuses the page field", async () => {
    await mount("#/browse");
    const menu = await waitFor(() => m.menu, "app-menu listener");
    await act(async () => menu({ payload: "search" }));
    expect(window.location.hash).toBe("#/search");
    const field = await waitFor(() => document.getElementById("pf-search-page-input"), "search page field");
    await waitFor(() => document.activeElement === field, "focus on #pf-search-page-input");
    expect(text(document.querySelector("main h1"))).toBe("Search");
  });
});
