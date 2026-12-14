/**
 * F042a (block users) inside the desktop shell (docs/features/F042-block-users.md, § 0.17 and § 4 desktop-dev).
 * Verification only: no desktop source changes.
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia`, with Tauri mocked.
 *
 * Gated on the F042 @webgame/ui build (`BlockedUsers` exported):
 * - On `#/u/sam` (`blocked: false`): `Block @sam` opens the dialog `Block @sam?` with focus on Cancel; `Block` sends
 *   `PUT {server}/api/users/sam/block`, the dialog closes, the h2 `You blocked @sam` has focus, `View profile` and
 *   `Unblock @sam` are shown, and `Block @sam` is gone.
 * - On `#/settings` (one blocked row for sam): the h2 `Blocked users`, a row with `@sam` and `Unblock @sam`; clicking
 *   it sends `DELETE {server}/api/users/sam/block`, the row goes and `You haven't blocked anyone.` shows.
 * - On `#/p/p1` (a post by sam, sam in `GET /api/users/me/blocks/ids`): `Hidden: you blocked @sam.` with `Show post`;
 *   clicking it shows the post body.
 * - Every request in each flow goes to the configured server.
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

/** True once the built @webgame/ui contains F042 blocks. */
const HAS_F042_UI = "BlockedUsers" in ui;
const SERVER = "http://192.168.1.5:8080";

const miaRef = { id: "u9", username: "mia", displayName: "Mia", avatarUrl: null };
const mia = { ...miaRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-01-01T00:00:00Z", role: "user" };
const samRef = { id: "u7", username: "sam", displayName: "Sam", avatarUrl: null };
const sam = { ...samRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-02-01T00:00:00Z", role: "user" };

const POST_BODY = "Sam's speedrun notes.";
const p1 = {
  id: "p1",
  author: samRef,
  body: POST_BODY,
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
};

type Call = { method: string; url: string };
let calls: Call[] = [];
let blockedIds: string[] = [];
let blockedRows: { user: typeof samRef; blockedAt: string }[] = [];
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
      if (path === "/api/users/me/blocks/ids") return json({ ids: blockedIds });
      if (path === "/api/users/me/blocks") return json({ items: blockedRows, total: blockedRows.length, page, perPage });
      if (path === "/api/users/sam/block" && method === "PUT") {
        blockedIds = [samRef.id];
        return json({ blocked: true });
      }
      if (path === "/api/users/sam/block" && method === "DELETE") {
        blockedIds = [];
        blockedRows = [];
        return json({ blocked: false });
      }
      if (path === "/api/users/sam") {
        return json({
          user: sam,
          games: [],
          gamesTotal: 0,
          followers: 3,
          following: 1,
          isFollowing: false,
          stats: { plays: 0, achievements: 0, screenshots: 0, collections: 0, posts: 1 },
          pinnedPost: null,
          blocked: blockedIds.includes(samRef.id),
        });
      }
      if (/^\/api\/users\/sam\/(posts|screenshots|collections|games)$/.test(path)) return json(empty);
      if (path === "/api/posts/p1" && method === "GET") return json(p1);
      if (path === "/api/posts/p1/replies") return json(empty);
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
const buttons = (scope: ParentNode = document) => Array.from(scope.querySelectorAll<HTMLButtonElement>("button"));
const byLabel = (label: string, scope: ParentNode = document) =>
  scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const byText = (label: string, scope: ParentNode = document) => buttons(scope).find((b) => text(b) === label);
const h2 = (label: string) => Array.from(document.querySelectorAll<HTMLElement>("h2")).find((h) => text(h) === label);
const requests = (path: string, method: string) => calls.filter((c) => c.method === method && new URL(c.url).pathname === path);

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
  blockedIds = [];
  blockedRows = [];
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

describe.skipIf(!HAS_F042_UI)("F042 desktop: block users (needs the F042 @webgame/ui build)", () => {
  it("#/u/sam: Block @sam opens the dialog on Cancel, Block PUTs to the server and shows the focused blocked notice", async () => {
    await mount("#/u/sam");
    const block = await waitFor(() => byLabel("Block @sam"), "Block @sam button");
    expect(text(block)).toBe("Block");
    await waitFor(() => requests("/api/users/me/blocks/ids", "GET").length > 0, "blocked ids load");

    await act(async () => block.click());
    const dialog = await waitFor(() => document.querySelector<HTMLElement>('.pf-block-dialog[role="dialog"]'), "block dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(text(dialog.querySelector("h2"))).toBe("Block @sam?");
    const cancel = byText("Cancel", dialog)!;
    expect(cancel).toBeDefined();
    await waitFor(() => document.activeElement === cancel, "focus on Cancel");
    expect(requests("/api/users/sam/block", "PUT")).toHaveLength(0);

    await act(async () => byText("Block", dialog)!.click());
    await waitFor(() => requests("/api/users/sam/block", "PUT").length > 0, "PUT block");
    expect(requests("/api/users/sam/block", "PUT").map((c) => c.url)).toEqual([`${SERVER}/api/users/sam/block`]);

    await waitFor(() => !document.querySelector(".pf-block-dialog"), "dialog closed");
    const notice = await waitFor(() => h2("You blocked @sam"), "blocked notice heading");
    expect(notice.closest("section.pf-blocked-notice")).not.toBeNull();
    await waitFor(() => document.activeElement === notice, "focus on the notice heading");
    expect(byText("View profile", notice.closest("section")!)).toBeDefined();
    expect(byLabel("Unblock @sam")).not.toBeNull();
    expect(byLabel("Block @sam")).toBeNull();
    expectAllOnServer();
  });

  it("#/settings: Blocked users lists sam; Unblock DELETEs on the server and the row goes", async () => {
    blockedIds = [samRef.id];
    blockedRows = [{ user: samRef, blockedAt: "2026-12-10T09:00:00.000Z" }];
    await mount("#/settings");
    const heading = await waitFor(() => h2("Blocked users"), "Blocked users heading");
    const section = heading.closest("section#pf-blocked-users")!;
    expect(section).not.toBeNull();
    const row = await waitFor(() => section.querySelector<HTMLElement>("li.pf-blocked-list__row"), "sam's row");
    expect(text(row)).toContain("@sam");
    const list = requests("/api/users/me/blocks", "GET");
    expect(list.length).toBeGreaterThan(0);
    expect(new URL(list[0].url).origin).toBe(SERVER);
    expect(new URL(list[0].url).searchParams.get("perPage")).toBe("20");

    const unblock = byLabel("Unblock @sam", row)!;
    expect(unblock).not.toBeNull();
    expect(text(unblock)).toBe("Unblock");
    await act(async () => unblock.click());
    await waitFor(() => requests("/api/users/sam/block", "DELETE").length > 0, "DELETE block");
    expect(requests("/api/users/sam/block", "DELETE").map((c) => c.url)).toEqual([`${SERVER}/api/users/sam/block`]);

    await waitFor(() => !section.querySelector("li.pf-blocked-list__row"), "row removed");
    await waitFor(() => text(section).includes("You haven't blocked anyone."), "empty state");
    expectAllOnServer();
  });

  it("#/p/p1: a post by blocked sam is collapsed with Show post, which reveals the body", async () => {
    blockedIds = [samRef.id];
    await mount("#/p/p1");
    const placeholder = await waitFor(
      () => document.querySelector<HTMLElement>('.pf-blocked-item[data-kind="post"]'),
      "collapsed post placeholder",
    );
    expect(text(placeholder.querySelector("p"))).toBe("Hidden: you blocked @sam.");
    expect(text(document.body)).not.toContain(POST_BODY);
    const show = placeholder.querySelector<HTMLButtonElement>("button")!;
    expect(text(show)).toBe("Show post");
    expect(show.getAttribute("aria-label")).toBe("Show post by @sam");
    expect(requests("/api/users/me/blocks/ids", "GET").map((c) => c.url)).toContain(`${SERVER}/api/users/me/blocks/ids`);

    await act(async () => show.click());
    await waitFor(() => text(document.body).includes(POST_BODY), "post body shown");
    expect(document.querySelector('.pf-blocked-item[data-kind="post"]')).toBeNull();
    expectAllOnServer();
  });
});
