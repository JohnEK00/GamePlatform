/**
 * F054 (#tags in posts) inside the desktop shell (docs/features/F054-hashtags-in-posts.md, § 4 desktop-dev and § 6).
 * Verification only: no desktop source changes.
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia`, with Tauri mocked.
 *
 * Gated on the F054 @webgame/ui build (`TagPosts` exported):
 * - On `#/p/p1` (post body `New levels! #Puzzle`): a link `#Puzzle` with `href` `#/tags/puzzle`; clicking it sets
 *   `#/tags/puzzle`.
 * - The tag page requests `GET {server}/api/tags/puzzle/posts?limit=5` and shows the h2 `Posts with #puzzle` with the
 *   mocked post's text.
 * - `Show more posts` passes back the mocked opaque `nextCursor` (a base64url string) as
 *   `GET {server}/api/tags/puzzle/posts?cursor=…&limit=5` and appends the next page.
 * - On `#/u/mia/posts`: typing `Loving #puz` in the composer requests `GET {server}/api/tag-suggestions?q=puz`; the
 *   listbox `Suggested tags` shows `#puzzle` (`214 games`) and `#puzzle-rpg` (`1 game`); Enter inserts `#puzzle `.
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

/** True once the built @webgame/ui contains F054 (the tag page's Posts section). */
const HAS_F054_UI = "TagPosts" in ui;
const SERVER = "http://192.168.1.5:8080";
/** An opaque cursor as the server might hand it out (base64url): passed back verbatim. */
const CURSOR = "eyJ0IjoiMjAyNi0xMi0yMFQwOTowMDowMFoiLCJpZCI6InQxIn0_-x";

const miaRef = { id: "u9", username: "mia", displayName: "Mia", avatarUrl: null };
const mia = { ...miaRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-01-01T00:00:00Z", role: "user" };
const kaiRef = { id: "u3", username: "kai", displayName: "Kai", avatarUrl: null };

const post = (id: string, body: string, createdAt: string) => ({
  id,
  author: kaiRef,
  body,
  attachment: null,
  createdAt,
  canDelete: false,
  path: `/p/${id}`,
  hearts: 0,
  myHeart: false,
  replyCount: 0,
  locked: false,
  pinned: false,
  images: [],
  mentions: [],
  notificationsMuted: false,
  saved: false,
});

const P1_BODY = "New levels! #Puzzle";
const p1 = post("p1", P1_BODY, "2026-12-21T12:00:00.000Z");
const t1 = post("t1", "Gridlock level pack is out #puzzle", "2026-12-20T09:00:00.000Z");
const t2 = post("t2", "Older thoughts on #puzzle design", "2026-12-10T09:00:00.000Z");

const profile = (user: typeof mia) => ({
  user,
  games: [],
  gamesTotal: 0,
  followers: 0,
  following: 0,
  isFollowing: false,
  stats: { plays: 0, achievements: 0, screenshots: 0, collections: 0, posts: 0 },
  pinnedPost: null,
  blocked: false,
});

type Call = { method: string; url: string };
let calls: Call[] = [];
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
      calls.push({ method, url });
      const u = new URL(url);
      const path = u.pathname;
      const page = Number(u.searchParams.get("page") ?? 1);
      const perPage = Number(u.searchParams.get("perPage") ?? 24);
      const empty = { items: [], total: 0, page, perPage };
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return json(mia);
      if (path === "/api/notifications/unread-count") return json({ unread: 0, latestAt: null, pollAfterSecs: 60 });
      if (path === "/api/users/me/blocks/ids") return json({ ids: [] });
      if (path === "/api/tags/puzzle/posts" && method === "GET") {
        const cursor = u.searchParams.get("cursor");
        if (cursor === null) return json({ items: [t1], nextCursor: CURSOR });
        if (cursor === CURSOR) return json({ items: [t2], nextCursor: null });
        return json({ error: { code: "bad_request", message: "Bad cursor" } }, 400);
      }
      if (path === "/api/tags/puzzle/collections") return json({ items: [], total: 0, page, perPage: 12 });
      if (path === "/api/tag-suggestions") {
        return json({ items: [{ tag: "puzzle", count: 214 }, { tag: "puzzle-rpg", count: 1 }] });
      }
      if (path === "/api/users/mia") return json(profile(mia));
      if (/^\/api\/users\/mia\/(posts|screenshots|collections|games)$/.test(path)) return json(empty);
      if (path === "/api/posts/p1" && method === "GET") return json(p1);
      if (path === "/api/posts/p1/replies") return json(empty);
      if (path === "/api/users/me/collections") return json([]);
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
const requests = (path: string, method = "GET") =>
  calls.filter((c) => c.method === method && new URL(c.url).pathname === path).map((c) => c.url);
const postsSection = () => document.querySelector<HTMLElement>("main section.pf-tag-posts");
const sectionTitle = () => text(postsSection()?.querySelector("h2"));
const sectionCards = () => Array.from(postsSection()?.querySelectorAll<HTMLElement>("article.pf-post") ?? []);
const showMore = () =>
  Array.from(postsSection()?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
    (b) => text(b) === "Show more posts",
  );

/** Sets a controlled textarea's value the way typing does (caret at the end) and fires React's change. */
async function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.setSelectionRange(value.length, value.length);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(el: HTMLElement, key: string) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }));
  });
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

describe.skipIf(!HAS_F054_UI)("F054 desktop: #tags in posts (needs the F054 @webgame/ui build)", () => {
  it("#/p/p1: #Puzzle links to #/tags/puzzle; the tag page loads Posts with #puzzle from the configured server", async () => {
    await mount("#/p/p1");
    const body = await waitFor(() => document.querySelector<HTMLElement>(".pf-post-page .pf-post__body"), "post body");
    const link = await waitFor(() => body.querySelector<HTMLAnchorElement>("a.pf-hashtag"), "#tag link");
    expect(text(body)).toBe(P1_BODY);
    expect(body.querySelectorAll("a.pf-hashtag")).toHaveLength(1);
    expect(text(link)).toBe("#Puzzle");
    expect(link.getAttribute("href")).toBe("#/tags/puzzle");
    // An in-app router link: same tab, no extra accessible name.
    expect(link.getAttribute("target")).toBeNull();
    expect(link.getAttribute("title")).toBeNull();
    expect(link.getAttribute("aria-label")).toBeNull();

    await act(async () => link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })));
    await waitFor(() => window.location.hash === "#/tags/puzzle", "hash #/tags/puzzle");

    await waitFor(() => sectionTitle() === "Posts with #puzzle", "Posts with #puzzle h2");
    expect(requests("/api/tags/puzzle/posts")).toEqual([`${SERVER}/api/tags/puzzle/posts?limit=5`]);
    await waitFor(() => sectionCards().length === 1, "one tag post");
    expect(text(postsSection())).toContain("Gridlock level pack is out #puzzle");
    // The tag inside a listed post links back to the same tag page.
    expect(sectionCards()[0].querySelector("a.pf-hashtag")?.getAttribute("href")).toBe("#/tags/puzzle");
    expectAllOnServer();
  });

  it("#/tags/puzzle: Show more posts passes the opaque cursor back to the configured server and appends", async () => {
    await mount("#/tags/puzzle");
    await waitFor(() => sectionTitle() === "Posts with #puzzle", "Posts with #puzzle h2");
    await waitFor(() => sectionCards().length === 1, "first page");
    const more = await waitFor(showMore, "Show more posts");

    await act(async () => more.click());
    await waitFor(() => sectionCards().length === 2, "second page appended");
    expect(requests("/api/tags/puzzle/posts")).toEqual([
      `${SERVER}/api/tags/puzzle/posts?limit=5`,
      `${SERVER}/api/tags/puzzle/posts?cursor=${encodeURIComponent(CURSOR)}&limit=5`,
    ]);
    const cards = sectionCards();
    expect(text(cards[0])).toContain("Gridlock level pack is out #puzzle");
    expect(text(cards[1])).toContain("Older thoughts on #puzzle design");
    // nextCursor null: the list has ended, so the button goes away.
    await waitFor(() => !showMore(), "Show more posts gone");
    expectAllOnServer();
  });

  it("#/u/mia/posts: typing #puz suggests game tags from the configured server; Enter inserts '#puzzle '", async () => {
    await mount("#/u/mia/posts");
    const label = await waitFor(
      () => Array.from(document.querySelectorAll<HTMLLabelElement>("label")).find((l) => text(l) === "Post text"),
      "Post text label",
    );
    const textarea = document.getElementById(label.htmlFor) as HTMLTextAreaElement;
    expect(textarea?.tagName).toBe("TEXTAREA");

    await act(async () => textarea.focus());
    await typeInto(textarea, "Loving #puz");
    // Debounced: nothing is sent straight away.
    expect(requests("/api/tag-suggestions")).toHaveLength(0);

    await waitFor(() => requests("/api/tag-suggestions").length > 0, "tag suggestions request");
    expect(requests("/api/tag-suggestions")).toEqual([`${SERVER}/api/tag-suggestions?q=puz`]);
    expect(requests("/api/mention-suggestions")).toEqual([]);

    const list = await waitFor(
      () => document.querySelector<HTMLUListElement>('ul.pf-mention-list[role="listbox"]'),
      "tag listbox",
    );
    expect(list.getAttribute("aria-label")).toBe("Suggested tags");
    const options = Array.from(list.querySelectorAll<HTMLLIElement>('[role="option"]'));
    expect(options.every((o) => o.classList.contains("pf-mention-list__option--tag"))).toBe(true);
    expect(options.map((o) => text(o.querySelector(".pf-mention-list__name")))).toEqual(["#puzzle", "#puzzle-rpg"]);
    expect(options.map((o) => text(o.querySelector(".pf-mention-list__handle")))).toEqual(["214 games", "1 game"]);
    expect(options.map((o) => o.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(textarea.getAttribute("aria-controls")).toBe(list.id);

    await press(textarea, "Enter");
    await waitFor(() => textarea.value === "Loving #puzzle ", "inserted tag");
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe("Loving #puzzle ".length);
    await waitFor(() => !document.querySelector(".pf-mention-list"), "list closed");
    expectAllOnServer();
  });
});
