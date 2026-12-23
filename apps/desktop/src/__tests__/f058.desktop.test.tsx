/**
 * F058 + F062 (post with a tag; opaque notification ids) inside the desktop shell
 * (docs/features/F058-post-with-a-tag-and-opaque-notification-ids.md, § 4 desktop-dev). Verification only: no desktop
 * source changes.
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia`, with Tauri mocked.
 *
 * Gated on the F058 @webgame/ui build (`postWithTagPath` exported):
 * - On `#/tags/puzzle`: the Posts section head has the link `Post with #puzzle` (`href` `#/u/mia/posts?tag=puzzle`).
 *   Clicking it lands on `#/u/mia/posts` (the hash loses `tag` by replace), and the composer textarea holds `#puzzle `
 *   with the caret after it and focus.
 * - F062: a notification with the 24-hex id `3f9a0c1e5b7d24680ace1357` is listed by the bell; activating it sends
 *   `POST {server}/api/notifications/read` with `{"ids":["3f9a…"],"upTo":"<updatedAt>"}`. On `#/notifications` the item
 *   carries `data-notif-id`, `Load more` passes the opaque `nextCursor` back verbatim, and an overlapping item with the
 *   same id is shown once.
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

/** True once the built @webgame/ui contains F058 (the `?tag=` composer prefill). */
const HAS_F058_UI = "postWithTagPath" in ui;
const SERVER = "http://192.168.1.5:8080";

/** F062 public ids: 24 lowercase hex characters. */
const HEX = "3f9a0c1e5b7d24680ace1357";
const HEX2 = "0a1b2c3d4e5f60718293a4b5";
const HEX3 = "00ff00ff00ff00ff00ff00ff";
/** An opaque notification cursor (base64url of `updatedAt|publicId`), passed back verbatim. */
const NOTIF_CURSOR = "MjAyNi0xMi0yMFQxMTowMDowMC4wMDBafDBhMWIyYzNkNGU1ZjYwNzE4Mjkz_-x";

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
const t1 = post("t1", "Gridlock level pack is out #puzzle", "2026-12-20T09:00:00.000Z");

const notif = (id: string, updatedAt: string, excerpt: string) => ({
  id,
  kind: "reply",
  actors: [kaiRef],
  actorCount: 1,
  eventCount: 1,
  game: { id: "g1", title: "Pixel Peaks", thumbnailUrl: null },
  commentId: "c7",
  excerpt,
  ownsThread: true,
  creatorHeart: false,
  read: false,
  createdAt: updatedAt,
  updatedAt,
  path: "/games/g1?comment=c7",
  threadId: "c7",
  collection: null,
  screenshot: null,
});
const n1 = notif(HEX, "2026-12-20T11:00:00.000Z", "Press Esc twice");
const n2 = notif(HEX2, "2026-12-20T10:00:00.000Z", "Nice level");
/** The same group as n1, bumped between pages: it must not be listed twice. */
const n1Again = { ...n1, excerpt: "Press Esc twice (edited)" };
const n3 = notif(HEX3, "2026-12-19T08:00:00.000Z", "Older reply");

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

type Call = { method: string; url: string; body: string | null };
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
      calls.push({ method, url, body: typeof init?.body === "string" ? init.body : null });
      const u = new URL(url);
      const path = u.pathname;
      const page = Number(u.searchParams.get("page") ?? 1);
      const perPage = Number(u.searchParams.get("perPage") ?? 24);
      const empty = { items: [], total: 0, page, perPage };
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return json(mia);
      if (path === "/api/notifications/unread-count") return json({ unread: 3, latestAt: n1.updatedAt, pollAfterSecs: 60 });
      if (path === "/api/notifications" && method === "GET") {
        const cursor = u.searchParams.get("cursor");
        if (cursor === null) return json({ items: [n1, n2], nextCursor: NOTIF_CURSOR, unread: 3 });
        if (cursor === NOTIF_CURSOR) return json({ items: [n1Again, n3], nextCursor: null, unread: 3 });
        return json({ error: { code: "bad_request", message: "Invalid cursor" } }, 400);
      }
      if (path === "/api/notifications/read" && method === "POST") return json({ unread: 2 });
      if (path === "/api/notifications/mutes") return json({ items: [], total: 0 });
      if (path === "/api/users/me/blocks/ids") return json({ ids: [] });
      if (path === "/api/tags/puzzle/posts" && method === "GET") return json({ items: [t1], nextCursor: null });
      if (path === "/api/tags/puzzle/collections") return json({ items: [], total: 0, page, perPage: 12 });
      if (path === "/api/users/mia") return json(profile(mia));
      if (/^\/api\/users\/mia\/(posts|screenshots|collections|games)$/.test(path)) return json(empty);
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
/** The accessible name of a link without aria-label: its text minus `aria-hidden` parts. */
function accessibleName(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  return text(clone);
}
const requests = (path: string, method = "GET") =>
  calls.filter((c) => c.method === method && new URL(c.url).pathname === path);
const clickLink = (a: HTMLElement) =>
  act(async () => {
    a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  });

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

describe.skipIf(!HAS_F058_UI)("F058 + F062 desktop: post with a tag, opaque notification ids (needs the F058 @webgame/ui build)", () => {
  it("#/tags/puzzle: Post with #puzzle opens #/u/mia/posts with '#puzzle ' typed, focused, and the tag param dropped", async () => {
    await mount("#/tags/puzzle");
    const section = await waitFor(() => document.querySelector<HTMLElement>("main section.pf-tag-posts"), "Posts section");
    await waitFor(() => text(section.querySelector("h2")) === "Posts with #puzzle", "Posts with #puzzle h2");
    const link = await waitFor(
      () => section.querySelector<HTMLAnchorElement>("a.pf-tag-posts__compose"),
      "Post with #puzzle link",
    );
    expect(accessibleName(link)).toBe("Post with #puzzle");
    expect(link.getAttribute("href")).toBe("#/u/mia/posts?tag=puzzle");
    // The head row holds the heading and the link (a section-level action, not a per-post one).
    const head = link.parentElement!;
    expect(head.classList.contains("pf-tag-posts__head")).toBe(true);
    expect(head.parentElement).toBe(section);
    expect(head.querySelector("h2#pf-tag-posts-title")).not.toBeNull();
    expect(section.querySelectorAll("a.pf-tag-posts__compose")).toHaveLength(1);
    expect(link.closest("article.pf-post")).toBeNull();

    const historyBefore = window.history.length;
    await clickLink(link);

    // The `?tag=` entry is replaced: the hash loses it and only the click's own entry is added.
    await waitFor(() => window.location.hash === "#/u/mia/posts", "hash #/u/mia/posts without tag");
    expect(window.history.length).toBe(historyBefore + 1);

    const textarea = await waitFor(
      () => document.querySelector<HTMLTextAreaElement>("form.pf-post-composer textarea"),
      "composer textarea",
    );
    await waitFor(() => textarea.value === "#puzzle ", "prefilled #puzzle");
    await waitFor(() => document.activeElement === textarea, "textarea focused");
    expect(textarea.selectionStart).toBe("#puzzle ".length);
    expect(textarea.selectionEnd).toBe("#puzzle ".length);
    // Still focused after the route settles (Layout's route focus doesn't take it back).
    await tick(50);
    expect(document.activeElement).toBe(textarea);
    expect(window.location.hash).toBe("#/u/mia/posts");
    // No post was sent: the prefill only types.
    expect(requests("/api/posts", "POST")).toHaveLength(0);
    expectAllOnServer();
  });

  it("bell: a 24-hex notification id is listed and sent back verbatim to POST {server}/api/notifications/read", async () => {
    await mount("#/tags/puzzle");
    const bell = await waitFor(
      () =>
        Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
          /^Notifications/.test(b.getAttribute("aria-label") ?? ""),
        ),
      "notification bell",
    );
    await act(async () => bell.click());
    const panel = await waitFor(() => document.getElementById("pf-notif-panel"), "notification panel");
    const li = await waitFor(
      () => panel.querySelector<HTMLLIElement>(`li.pf-notif[data-notif-id="${HEX}"]`),
      "hex-id notification in the panel",
    );
    expect(requests("/api/notifications").map((c) => c.url)).toEqual([`${SERVER}/api/notifications?limit=10`]);

    const a = li.querySelector<HTMLAnchorElement>("a.pf-notif__link")!;
    expect(a.getAttribute("href")).toBe("#/games/g1?comment=c7");
    await clickLink(a);

    await waitFor(() => requests("/api/notifications/read", "POST").length > 0, "mark-read request");
    const reads = requests("/api/notifications/read", "POST");
    expect(reads).toHaveLength(1);
    expect(reads[0].url).toBe(`${SERVER}/api/notifications/read`);
    expect(reads[0].body).toBe(`{"ids":["${HEX}"],"upTo":"${n1.updatedAt}"}`);
    expect(JSON.parse(reads[0].body ?? "null")).toEqual({ ids: [HEX], upTo: n1.updatedAt });
    expectAllOnServer();
  });

  it("#/notifications: data-notif-id is the hex id; Load more sends the cursor back verbatim and dedupes by id", async () => {
    await mount("#/notifications");
    const pageIds = () =>
      Array.from(document.querySelectorAll<HTMLLIElement>(".pf-notif-list--page li.pf-notif[data-notif-id]")).map(
        (li) => li.dataset.notifId,
      );
    await waitFor(() => pageIds().length === 2, "first page");
    expect(pageIds()).toEqual([HEX, HEX2]);
    const first = document.querySelector<HTMLLIElement>(`.pf-notif-list--page li.pf-notif[data-notif-id="${HEX}"]`)!;
    expect(first).not.toBeNull();
    // The id is also a valid DOM id suffix: the mute button's aria-describedby resolves inside the item.
    const mute = first.querySelector<HTMLButtonElement>("button.pf-notif__mute")!;
    expect(mute).not.toBeNull();
    expect(mute.getAttribute("aria-describedby")).toBe(`pf-notif-text-${HEX}`);
    const desc = document.getElementById(`pf-notif-text-${HEX}`);
    expect(desc).not.toBeNull();
    expect(first.contains(desc)).toBe(true);

    const more = await waitFor(
      () => Array.from(document.querySelectorAll<HTMLButtonElement>("main button")).find((b) => text(b) === "Load more"),
      "Load more",
    );
    await act(async () => more.click());
    await waitFor(() => pageIds().length === 3, "second page merged");
    // n1 came back on page 2 (bumped between pages): listed once, in its place.
    expect(pageIds()).toEqual([HEX, HEX2, HEX3]);
    expect(document.querySelectorAll(`.pf-notif-list--page li.pf-notif[data-notif-id="${HEX}"]`)).toHaveLength(1);

    const pages = requests("/api/notifications").map((c) => c.url);
    expect(pages).toContain(`${SERVER}/api/notifications?limit=20`);
    expect(pages).toContain(`${SERVER}/api/notifications?cursor=${encodeURIComponent(NOTIF_CURSOR)}&limit=20`);
    // The cursor went back exactly as received.
    const cursorCall = pages.find((p) => new URL(p).searchParams.has("cursor"))!;
    expect(new URL(cursorCall).searchParams.get("cursor")).toBe(NOTIF_CURSOR);
    // nextCursor null: the list has ended.
    await waitFor(
      () => !Array.from(document.querySelectorAll("main button")).some((b) => text(b) === "Load more"),
      "Load more gone",
    );
    expectAllOnServer();
  });
});
