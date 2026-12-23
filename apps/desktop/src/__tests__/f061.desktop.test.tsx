/**
 * F061 + F063 (staff pick notifications; opaque feed ids) inside the desktop shell
 * (docs/features/F061-staff-pick-notifications-and-opaque-feed-ids.md, § 4 desktop-dev). Verification only: no desktop
 * source changes.
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia`, with Tauri mocked.
 *
 * Gated on the F061 @webgame/ui build (`NOTIFICATION_KINDS` includes `"homePicked"`):
 * - Bell: a `homePicked` item (`actors: []`) reads `Space Dodge is a staff pick on the home page`, shows
 *   `img.pf-notif__game-thumb` from the configured server in the avatar slot, and activating it goes to `#/`.
 * - `#/notifications`: the row has no Mute action.
 * - OS notifications on and the window unfocused: a new `homePicked` item invokes `show_os_notification` with the body
 *   `Space Dodge is a staff pick on the home page`.
 * - `#/settings`: the switch `My games picked for the home page` sends
 *   `PUT {server}/api/notifications/settings` with `{"homePicks":false}`; it's absent when the server omits the field.
 * - F063 `#/feed`: 40-hex ids render, `Load more` sends the 40-hex `nextCursor` back verbatim, and an overlapping item
 *   with the same id is shown once.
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
import { OS_NOTIFICATIONS_KEY } from "../platform";
import { SERVER_STORAGE_KEY } from "../server";

/** True once the built @webgame/ui contains F061 (the `homePicked` kind). */
const HAS_F061_UI = (ui.NOTIFICATION_KINDS as readonly string[]).includes("homePicked");
const SERVER = "http://192.168.1.5:8080";
const STAFF_PICK_TEXT = "Space Dodge is a staff pick on the home page";

/** F062 notification id (24 hex). */
const NOTIF_ID = "5e1f0c2a9b8d7e6f50413c2b";
/** F063 feed ids (40 hex). */
const FEED_A = "0123456789abcdef0123456789abcdef01234567";
const FEED_B = "89abcdef0123456789abcdef0123456789abcdef";
const FEED_C = "fedcba9876543210fedcba9876543210fedcba98";

const miaRef = { id: "u9", username: "mia", displayName: "Mia", avatarUrl: null };
const mia = { ...miaRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-01-01T00:00:00Z", role: "user" };
const kaiRef = { id: "u3", username: "kai", displayName: "Kai", avatarUrl: null };

const homePicked = (updatedAt: string) => ({
  id: NOTIF_ID,
  kind: "homePicked",
  actors: [],
  actorCount: 0,
  eventCount: 1,
  game: { id: "g5", title: "Space Dodge", thumbnailUrl: "/uploads/thumbs/g5.png" },
  commentId: null,
  excerpt: null,
  ownsThread: false,
  creatorHeart: false,
  read: false,
  createdAt: updatedAt,
  updatedAt,
  path: "/",
  threadId: null,
  collection: null,
  screenshot: null,
  postId: null,
  mentionIn: null,
});
const PICKED_AT = "2026-12-23T10:00:00.000Z";
const picked = homePicked(PICKED_AT);

const baseSettings = {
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

const gameOf = (id: string, title: string) => ({
  id,
  title,
  description: "",
  tags: [],
  owner: kaiRef,
  thumbnailUrl: null,
  plays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  published: true,
  createdAt: "2026-12-19T08:00:00.000Z",
  updatedAt: "2026-12-19T08:00:00.000Z",
  favorites: 0,
  playsWeek: 0,
});
const feedItem = (id: string, gameId: string, title: string, createdAt: string) => ({
  id,
  kind: "gamePublished",
  actor: kaiRef,
  game: { ...gameOf(gameId, title), createdAt, updatedAt: createdAt },
  reason: "following",
  tag: null,
  createdAt,
  version: 1,
  score: null,
  achievement: null,
  collection: null,
  screenshots: null,
});
const itemA = feedItem(FEED_A, "g1", "Pixel Peaks", "2026-12-22T10:00:00.000Z");
const itemB = feedItem(FEED_B, "g2", "Neon Run", "2026-12-21T10:00:00.000Z");
const itemC = feedItem(FEED_C, "g3", "Moon Miner", "2026-12-20T10:00:00.000Z");

type Call = { method: string; url: string; body: string | null };
let calls: Call[] = [];
let settings: Record<string, boolean> = {};
let unreadCount = { unread: 1, latestAt: PICKED_AT as string | null, pollAfterSecs: 60 };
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
      const body = typeof init?.body === "string" ? init.body : null;
      calls.push({ method, url, body });
      const u = new URL(url);
      const path = u.pathname;
      const page = Number(u.searchParams.get("page") ?? 1);
      const perPage = Number(u.searchParams.get("perPage") ?? 24);
      const empty = { items: [], total: 0, page, perPage };
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return json(mia);
      if (path === "/api/notifications/unread-count") return json(unreadCount);
      if (path === "/api/notifications" && method === "GET") return json({ items: [picked], nextCursor: null, unread: 1 });
      if (path === "/api/notifications/read" && method === "POST") return json({ unread: 0 });
      if (path === "/api/notifications/settings" && method === "GET") return json(settings);
      if (path === "/api/notifications/settings" && method === "PUT") {
        settings = { ...settings, ...(JSON.parse(body ?? "{}") as Record<string, boolean>) };
        return json(settings);
      }
      if (path === "/api/notifications/mutes") return json({ items: [], total: 0 });
      if (path === "/api/users/me/blocks/ids") return json({ ids: [] });
      if (path === "/api/users/me/blocks") return json(empty);
      if (path === "/api/users/me/followed-tags") return json({ items: [], max: 50 });
      if (path === "/api/feed") {
        const cursor = u.searchParams.get("cursor");
        if (cursor === null) return json({ items: [itemA, itemB], nextCursor: FEED_B });
        // The overlapping item B comes back on page 2: listed once.
        if (cursor === FEED_B) return json({ items: [itemB, itemC], nextCursor: null });
        return json({ error: { code: "bad_request", message: "cursor is invalid" } }, 400);
      }
      if (path === "/api/feed/suggestions") return json([]);
      if (path === "/api/users/me/collections") return json([]);
      if (path === "/api/creators/spotlight") return json({ day: "2026-12-23", creator: null, games: [] });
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
/** The visible summary without the screen-reader-only `Unread: ` prefix. */
function summary(li: Element): string {
  const clone = li.querySelector(".pf-notif__text")!.cloneNode(true) as Element;
  clone.querySelectorAll(".pf-sr-only").forEach((n) => n.remove());
  return text(clone);
}
const requests = (path: string, method = "GET") =>
  calls.filter((c) => c.method === method && new URL(c.url).pathname === path);
const clickLink = (a: HTMLElement) =>
  act(async () => {
    a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  });
const osShows = () => m.invoke.mock.calls.filter(([cmd]) => cmd === "show_os_notification");

/** Every fetch went to the configured server (nothing relative, nothing to the app origin). */
function expectAllOnServer() {
  expect(calls.length).toBeGreaterThan(0);
  for (const c of calls) expect(new URL(c.url).origin, c.url).toBe(SERVER);
}

/** Checks the row shape every surface shares: thumbnail avatar, star kind icon, one link to `/`. */
function expectStaffPickRow(li: HTMLLIElement) {
  expect(summary(li)).toBe(STAFF_PICK_TEXT);
  expect(text(li.querySelector(".pf-notif__game"))).toBe("Space Dodge");
  expect(li.querySelector(".pf-notif__text strong")).toBeNull();
  const avatars = li.querySelector<HTMLElement>(".pf-notif__avatars")!;
  expect(avatars.getAttribute("aria-hidden")).toBe("true");
  const thumb = avatars.querySelector<HTMLImageElement>("img.pf-notif__game-thumb")!;
  expect(thumb).not.toBeNull();
  expect(thumb.getAttribute("src")!.startsWith(`${SERVER}/`)).toBe(true);
  expect(thumb.getAttribute("src")).toBe(`${SERVER}/uploads/thumbs/g5.png`);
  expect(thumb.getAttribute("alt")).toBe("");
  // No actor avatars: the thumbnail is the only thing in the slot.
  expect(avatars.children).toHaveLength(1);
  const kind = li.querySelector<HTMLElement>(".pf-notif__kind--home-pick")!;
  expect(kind).not.toBeNull();
  expect(kind.getAttribute("aria-hidden")).toBe("true");
  expect(kind.textContent).toBe(String.fromCodePoint(0x2605));
  const links = li.querySelectorAll<HTMLAnchorElement>("a");
  expect(links).toHaveLength(1);
  expect(links[0].getAttribute("href")).toBe("#/");
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem(SERVER_STORAGE_KEY, SERVER);
  localStorage.setItem("webgame.token", "tok");
  m.isTauri.mockReturnValue(true);
  m.invoke.mockReset();
  m.invoke.mockImplementation(async () => undefined);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  Element.prototype.scrollIntoView = function () {};
  settings = { ...baseSettings, homePicks: true };
  unreadCount = { unread: 1, latestAt: PICKED_AT, pollAfterSecs: 60 };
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

describe.skipIf(!HAS_F061_UI)("F061 + F063 desktop: staff pick notifications, opaque feed ids (needs the F061 @webgame/ui build)", () => {
  it("bell: the homePicked row shows the game thumbnail from the server and its text; activating it opens #/", async () => {
    await mount("#/feed");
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
      () => panel.querySelector<HTMLLIElement>(`li.pf-notif[data-notif-id="${NOTIF_ID}"]`),
      "staff pick notification in the panel",
    );
    expect(requests("/api/notifications").map((c) => c.url)).toContain(`${SERVER}/api/notifications?limit=10`);
    expectStaffPickRow(li);

    await clickLink(li.querySelector<HTMLAnchorElement>("a.pf-notif__link")!);
    await waitFor(() => window.location.hash === "#/", "hash #/");
    await waitFor(() => requests("/api/notifications/read", "POST").length > 0, "mark-read request");
    const reads = requests("/api/notifications/read", "POST");
    expect(reads[0].url).toBe(`${SERVER}/api/notifications/read`);
    expect(JSON.parse(reads[0].body ?? "null")).toEqual({ ids: [NOTIF_ID], upTo: PICKED_AT });
    expectAllOnServer();
  });

  it("#/notifications: the staff pick row has the same shape and no Mute action", async () => {
    await mount("#/notifications");
    const li = await waitFor(
      () => document.querySelector<HTMLLIElement>(`.pf-notif-list--page li.pf-notif[data-notif-id="${NOTIF_ID}"]`),
      "staff pick notification on the page",
    );
    expectStaffPickRow(li);
    expect(li.querySelector("button.pf-notif__mute")).toBeNull();
    expect(li.querySelectorAll("button")).toHaveLength(0);
    expect(li.classList.contains("pf-notif--mutable")).toBe(false);
    expect(text(document.querySelector("main"))).not.toMatch(/Mute (game|thread|this post)/);
    expectAllOnServer();
  });

  it("OS notifications: a new homePicked item invokes show_os_notification with the staff pick text", async () => {
    localStorage.setItem(OS_NOTIFICATIONS_KEY, "1");
    // The device watermark is older than the pick, so the pick is new.
    localStorage.setItem(ui.OS_WATERMARK_PREFIX + miaRef.id, "2026-12-23T09:00:00.000Z");
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    await mount("#/feed");

    await waitFor(() => osShows().length > 0, "show_os_notification");
    const shows = osShows();
    expect(shows).toHaveLength(1);
    expect(shows[0][1]).toEqual({ title: ui.OS_NOTIFICATION_TITLE, body: STAFF_PICK_TEXT });
    // The unread page was fetched from the configured server.
    const unreadPage = requests("/api/notifications").find((c) => new URL(c.url).searchParams.get("unread") === "true");
    expect(unreadPage, "unread notifications page").toBeDefined();
    expect(new URL(unreadPage!.url).origin).toBe(SERVER);
    // The watermark moved to the pick: it won't be shown again.
    expect(localStorage.getItem(ui.OS_WATERMARK_PREFIX + miaRef.id)).toBe(PICKED_AT);
    expectAllOnServer();
  });

  it("#/settings: 'My games picked for the home page' PUTs {homePicks:false} to the configured server", async () => {
    await mount("#/settings");
    const label = await waitFor(() => document.getElementById("pf-notif-set-homePicks-label"), "homePicks switch");
    expect(text(label)).toBe("My games picked for the home page");
    expect(text(document.getElementById("pf-notif-set-homePicks-hint"))).toBe("An admin features a game you made on the home page.");
    const input = label.closest("label.pf-switch")!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(input.checked).toBe(true);
    expect(input.getAttribute("aria-labelledby")).toBe("pf-notif-set-homePicks-label");
    // Right after the collections switch.
    const keys = Array.from(document.querySelectorAll<HTMLElement>("section#notifications strong[id^='pf-notif-set-']")).map((s) =>
      s.id.replace(/^pf-notif-set-|-label$/g, ""),
    );
    expect(keys[keys.indexOf("collections") + 1]).toBe("homePicks");

    await act(async () => input.click());
    await waitFor(() => requests("/api/notifications/settings", "PUT").length > 0, "PUT settings");
    const puts = requests("/api/notifications/settings", "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0].url).toBe(`${SERVER}/api/notifications/settings`);
    expect(puts[0].body).toBe(`{"homePicks":false}`);
    await waitFor(() => !input.checked, "switch off");
    expectAllOnServer();
  });

  it("#/settings: the switch is absent when the server's settings omit homePicks", async () => {
    settings = { ...baseSettings };
    await mount("#/settings");
    await waitFor(() => document.getElementById("pf-notif-set-collections-label"), "notification settings loaded");
    expect(document.getElementById("pf-notif-set-homePicks-label")).toBeNull();
    expect(text(document.querySelector("section#notifications"))).not.toContain("My games picked for the home page");
    expectAllOnServer();
  });

  it("#/feed: 40-hex ids render, Load more sends the 40-hex cursor verbatim and an overlapping id is shown once", async () => {
    await mount("#/feed");
    const feedIds = () =>
      Array.from(document.querySelectorAll<HTMLElement>("main article[data-feed-id]")).map((a) => a.getAttribute("data-feed-id"));
    await waitFor(() => feedIds().length === 2, "first feed page");
    expect(feedIds()).toEqual([FEED_A, FEED_B]);
    for (const id of feedIds()) expect(id).toMatch(/^[0-9a-f]{40}$/);
    expect(requests("/api/feed").every((c) => !new URL(c.url).searchParams.has("cursor"))).toBe(true);

    const more = await waitFor(
      () => Array.from(document.querySelectorAll<HTMLButtonElement>("main button")).find((b) => text(b) === "Load more"),
      "Load more",
    );
    await act(async () => more.click());
    await waitFor(() => feedIds().length === 3, "second feed page merged");
    expect(feedIds()).toEqual([FEED_A, FEED_B, FEED_C]);
    expect(document.querySelectorAll(`main article[data-feed-id="${FEED_B}"]`)).toHaveLength(1);

    const paged = requests("/api/feed").filter((c) => new URL(c.url).searchParams.has("cursor"));
    expect(paged).toHaveLength(1);
    expect(paged[0].url.startsWith(`${SERVER}/api/feed?`)).toBe(true);
    expect(paged[0].url).toContain(`cursor=${FEED_B}`);
    expect(new URL(paged[0].url).searchParams.get("cursor")).toBe(FEED_B);
    await waitFor(
      () => !Array.from(document.querySelectorAll("main button")).some((b) => text(b) === "Load more"),
      "Load more gone",
    );
    expect(text(document.querySelector("main"))).toContain("Moon Miner");
    expectAllOnServer();
  });
});
