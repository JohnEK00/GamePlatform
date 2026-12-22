/**
 * F056 (item actions menu) inside the desktop shell (docs/features/F056-item-actions-menu.md, § 4 desktop-dev item 5).
 * Verification only: no desktop source changes.
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server in the
 * F040 shape (post p1 by kai, reply r1 by sam), signed in as `mia`, with Tauri mocked.
 *
 * Gated on the F056 @webgame/ui build (`ItemMenu` exported). On `#/p/p1`:
 * - `Copy link` in the `More actions for reply by Sam` menu writes `http://192.168.1.5:8080/p/p1?reply=r1` (the
 *   configured server's origin, never a `#/` URL) to the clipboard and shows the toast `Link copied`; focus is back on
 *   the reply's More actions button.
 * - Keyboard: with focus on `More actions for reply by Sam`, ArrowDown opens the `role="menu"` labelled
 *   `Actions for reply by Sam` with focus on `Copy link`; Escape closes it and focus returns to the button.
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

/** True once the built @webgame/ui contains F056 (the item actions menu). */
const HAS_F056_UI = "ItemMenu" in ui;
const SERVER = "http://192.168.1.5:8080";
const MORE_REPLY = "More actions for reply by Sam";

const miaRef = { id: "u9", username: "mia", displayName: "Mia", avatarUrl: null };
const mia = { ...miaRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-01-01T00:00:00Z", role: "user" };
const samRef = { id: "u7", username: "sam", displayName: "Sam", avatarUrl: null };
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
  replyCount: 1,
  locked: false,
  pinned: false,
  images: [],
  mentions: [],
  notificationsMuted: false,
};
const r1 = {
  id: "r1",
  postId: "p1",
  author: samRef,
  replyTo: null,
  body: "Great tips, thanks!",
  createdAt: "2026-12-01T13:00:00.000Z",
  byPostAuthor: false,
  canDelete: false,
  path: "/p/p1?reply=r1",
  mentions: [],
  hearts: 2,
  myHeart: false,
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
let root: Root | null = null;
let host: HTMLDivElement | null = null;
let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
const clipboardDesc = Object.getOwnPropertyDescriptor(navigator, "clipboard");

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
      if (path === "/api/notifications/settings") return json(settings);
      if (path === "/api/notifications/mutes") return json({ items: [], total: 0 });
      if (path === "/api/users/me/blocks/ids") return json({ ids: [] });
      if (path === "/api/users/me/blocks") return json(empty);
      if (path === "/api/posts/p1" && method === "GET") return json(p1);
      if (path === "/api/posts/p1/replies" && method === "GET") return json({ items: [r1], total: 1, page: 1, perPage: 200 });
      if (path === "/api/users/me/collections") return json([]);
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

/** Opens the item's More actions menu when the built UI has F056; a no-op otherwise (the controls are inline). */
async function openItemMenu(label: string, scope: ParentNode = document) {
  const btn = scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (btn) await act(async () => btn.click());
}

async function key(target: Element, k: string) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });
}

/** Every fetch went to the configured server (nothing relative, nothing to the app origin). */
function expectAllOnServer() {
  expect(calls.length).toBeGreaterThan(0);
  for (const c of calls) expect(new URL(c.url).origin, c.url).toBe(SERVER);
}

async function mountReply() {
  await mount("#/p/p1");
  const reply = await waitFor(() => document.querySelector<HTMLElement>("article#reply-r1"), "reply r1");
  const more = await waitFor(() => byLabel(MORE_REPLY, reply), "More actions for reply by Sam");
  return { reply, more };
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem(SERVER_STORAGE_KEY, SERVER);
  localStorage.setItem("webgame.token", "tok");
  m.isTauri.mockReturnValue(true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  Element.prototype.scrollIntoView = function () {};
  writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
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
  if (clipboardDesc) Object.defineProperty(navigator, "clipboard", clipboardDesc);
  else delete (navigator as { clipboard?: unknown }).clipboard;
  localStorage.clear();
  window.location.hash = "";
});

describe.skipIf(!HAS_F056_UI)("F056 desktop: item actions menu on #/p/p1 (needs the F056 @webgame/ui build)", () => {
  it("Copy link in the reply menu copies {server}/p/p1?reply=r1 (not a #/ URL) and shows Link copied", async () => {
    const { reply, more } = await mountReply();
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    expect(more.getAttribute("aria-expanded")).toBe("false");

    await openItemMenu(MORE_REPLY, reply);
    const menu = await waitFor(() => reply.querySelector<HTMLElement>('[role="menu"]'), "reply menu");
    const copy = menuItems(menu).find((b) => text(b) === "Copy link");
    expect(copy).toBeDefined();
    expect(writeText).not.toHaveBeenCalled();

    await act(async () => copy!.click());
    await waitFor(() => writeText.mock.calls.length > 0, "clipboard write");
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0][0];
    expect(copied).toBe(`${SERVER}/p/p1?reply=r1`);
    expect(copied).not.toContain("#");
    expect(new URL(copied).origin).toBe(SERVER);

    await waitFor(() => text(document.body).includes("Link copied"), "Link copied toast");
    expect(reply.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(byLabel(MORE_REPLY, reply));
    expect(reply.querySelector(".pf-itemmenu__fallback")).toBeNull();
    expectAllOnServer();
  });

  it("keyboard: ArrowDown opens the reply menu on Copy link; Escape closes it and focus returns to the button", async () => {
    const { reply, more } = await mountReply();
    await act(async () => more.focus());
    expect(document.activeElement).toBe(more);
    expect(document.querySelector('[role="menu"]')).toBeNull();

    await key(more, "ArrowDown");
    const menu = await waitFor(() => reply.querySelector<HTMLElement>('[role="menu"]'), "reply menu");
    expect(menu.getAttribute("aria-label")).toBe("Actions for reply by Sam");
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(more.getAttribute("aria-controls")).toBe(menu.id);
    const first = menuItems(menu)[0];
    expect(text(first)).toBe("Copy link");
    await waitFor(() => document.activeElement === first, "focus on Copy link");

    await key(first, "Escape");
    await waitFor(() => !reply.querySelector('[role="menu"]'), "menu closed");
    await waitFor(() => document.activeElement === byLabel(MORE_REPLY, reply), "focus back on More actions");
    expect(byLabel(MORE_REPLY, reply)!.getAttribute("aria-expanded")).toBe("false");
    expect(writeText).not.toHaveBeenCalled();
  });
});
