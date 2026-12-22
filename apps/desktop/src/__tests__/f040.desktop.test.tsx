/**
 * F040 + F042b (post mutes, reply hearts, blocking from content) inside the desktop shell
 * (docs/features/F040-post-mutes-reply-hearts-and-blocks-2.md, § 4 desktop-dev). Verification only: no desktop source
 * changes. `WebGameProviders` (which the desktop `App` composes itself) includes `BlockActionProvider`, so the block
 * action from content works in the desktop composition; the reply flow below proves it end to end.
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia`, with Tauri mocked.
 *
 * Gated on the F040 @webgame/ui build (`useBlockAction` exported):
 * - On `#/p/p1` (a post by kai, `notificationsMuted: false`; reply r1 by sam with `hearts: 2, myHeart: false`):
 *   - `Heart reply by Sam, 2 hearts` sends `PUT {server}/api/post-replies/r1/heart` and the count shows 3;
 *   - `Mute post` (`Mute post by Kai`) sends `PUT {server}/api/notifications/mutes/posts/p1`, the toast shows and the
 *     button reads `Unmute post`;
 *   - the reply's `Block @sam` opens `Block @sam?`; `Block` sends `PUT {server}/api/users/sam/block`, the reply shows
 *     `Hidden: you blocked @sam.` and focus is on `Show reply`.
 *   - With F056 (`ItemMenu` exported), `Mute post` and `Block @sam` are items of the `More actions for post by Kai` /
 *     `More actions for reply by Sam` menus: the test opens the menu first, and after muting focus is on the post's
 *     More actions button.
 * - On `#/settings` (one post mute row for p1 by Kai): `Post by Kai` and `Unmute post by Kai`, which sends
 *   `DELETE {server}/api/notifications/mutes/posts/p1`.
 * - A `postReplyHeart` notification from Sam gives the OS notification body `Sam hearted your reply`, no excerpt.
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
import { OS_NOTIFICATION_TITLE, osNotificationsFor, type Notification } from "@webgame/ui";
import { App } from "../App";
import { SERVER_STORAGE_KEY } from "../server";

/** True once the built @webgame/ui contains F040 / F042b. */
const HAS_F040_UI = "useBlockAction" in ui;
const SERVER = "http://192.168.1.5:8080";
const POST_MUTED_TOAST = "Post muted. Replies, hearts and mentions in it won't notify you.";

const miaRef = { id: "u9", username: "mia", displayName: "Mia", avatarUrl: null };
const mia = { ...miaRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-01-01T00:00:00Z", role: "user" };
const samRef = { id: "u7", username: "sam", displayName: "Sam", avatarUrl: null };
const kaiRef = { id: "u3", username: "kai", displayName: "Kai", avatarUrl: null };

const POST_BODY = "Kai's level editor tips.";
const REPLY_BODY = "Great tips, thanks!";
const p1 = {
  id: "p1",
  author: kaiRef,
  body: POST_BODY,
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
  body: REPLY_BODY,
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
let blockedIds: string[] = [];
let mutes: unknown[] = [];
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
      if (path === "/api/notifications/settings") return json(settings);
      if (path === "/api/notifications/mutes") return json({ items: mutes, total: mutes.length });
      if (path === "/api/notifications/mutes/posts/p1" && method === "PUT") return json({ muted: true, unread: 0 });
      if (path === "/api/notifications/mutes/posts/p1" && method === "DELETE") {
        mutes = [];
        return json({ muted: false, unread: 0 });
      }
      if (path === "/api/users/me/blocks/ids") return json({ ids: blockedIds });
      if (path === "/api/users/me/blocks") return json(empty);
      if (path === "/api/users/sam/block" && method === "PUT") {
        blockedIds = [samRef.id];
        return json({ blocked: true });
      }
      if (path === "/api/posts/p1" && method === "GET") return json(p1);
      if (path === "/api/posts/p1/replies" && method === "GET") return json({ items: [r1], total: 1, page: 1, perPage: 200 });
      if (path === "/api/post-replies/r1/heart" && method === "PUT") return json({ hearted: true, hearts: 3 });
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
const requests = (path: string, method: string) => calls.filter((c) => c.method === method && new URL(c.url).pathname === path);

/** True once the built @webgame/ui contains F056 (the item actions menu). */
const HAS_F056_UI = "ItemMenu" in ui;
const MORE_POST = "More actions for post by Kai";
/** Opens the item's More actions menu when the built UI has F056; a no-op otherwise (the controls are inline). */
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
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  Element.prototype.scrollIntoView = function () {};
  blockedIds = [];
  mutes = [];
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

describe.skipIf(!HAS_F040_UI)("F040 desktop: post page (needs the F040 @webgame/ui build)", () => {
  it("#/p/p1: hearting Sam's reply PUTs to the server and the count shows 3", async () => {
    await mount("#/p/p1");
    const heart = await waitFor(() => byLabel("Heart reply by Sam, 2 hearts"), "reply heart button");
    expect(heart.closest("#reply-r1")).not.toBeNull();
    expect(requests("/api/post-replies/r1/heart", "PUT")).toHaveLength(0);

    await act(async () => heart.click());
    await waitFor(() => requests("/api/post-replies/r1/heart", "PUT").length > 0, "PUT reply heart");
    expect(requests("/api/post-replies/r1/heart", "PUT").map((c) => c.url)).toEqual([`${SERVER}/api/post-replies/r1/heart`]);
    const after = await waitFor(() => byLabel("Heart reply by Sam, 3 hearts"), "reply heart with 3");
    expect(text(after)).toContain("3");
    expectAllOnServer();
  });

  it("#/p/p1: Mute post PUTs the post mute, shows the toast and turns into Unmute post", async () => {
    await mount("#/p/p1");
    await waitFor(() => byLabel(MORE_POST) ?? (!HAS_F056_UI && byLabel("Mute post by Kai")), "post actions");
    await openItemMenu(MORE_POST);
    const mute = await waitFor(() => byLabel("Mute post by Kai"), "Mute post button");
    expect(text(mute)).toBe("Mute post");
    expect(mute.classList.contains("pf-post__mute")).toBe(true);
    expect(mute.hasAttribute("aria-pressed")).toBe(false);

    await act(async () => mute.click());
    await waitFor(() => requests("/api/notifications/mutes/posts/p1", "PUT").length > 0, "PUT post mute");
    expect(requests("/api/notifications/mutes/posts/p1", "PUT").map((c) => c.url)).toEqual([
      `${SERVER}/api/notifications/mutes/posts/p1`,
    ]);
    await waitFor(() => text(document.body).includes(POST_MUTED_TOAST), "post muted toast");
    if (HAS_F056_UI) {
      // Choosing the item closes the menu and leaves focus on the post's More actions button.
      await waitFor(() => document.activeElement === byLabel(MORE_POST), "focus on More actions for post by Kai");
      expect(document.querySelector('[role="menu"]')).toBeNull();
      await openItemMenu(MORE_POST);
    }
    const unmute = await waitFor(() => byLabel("Unmute post by Kai"), "Unmute post button");
    expect(text(unmute)).toBe("Unmute post");
    expectAllOnServer();
  });

  it("#/p/p1: Block @sam on the reply PUTs the block, collapses the reply and focuses Show reply", async () => {
    await mount("#/p/p1");
    const reply = await waitFor(() => document.querySelector<HTMLElement>("article#reply-r1"), "reply r1");
    await waitFor(() => requests("/api/users/me/blocks/ids", "GET").length > 0, "blocked ids load");
    await openItemMenu("More actions for reply by Sam", reply);
    const block = await waitFor(() => byLabel("Block @sam", reply), "Block @sam on the reply");
    expect(text(block)).toBe(HAS_F056_UI ? "Block @sam" : "Block");
    expect(block.getAttribute("aria-haspopup")).toBe("dialog");

    await act(async () => block.click());
    const dialog = await waitFor(() => document.querySelector<HTMLElement>('.pf-block-dialog[role="dialog"]'), "block dialog");
    expect(text(dialog.querySelector("h2"))).toBe("Block @sam?");
    expect(requests("/api/users/sam/block", "PUT")).toHaveLength(0);

    await act(async () => byText("Block", dialog)!.click());
    await waitFor(() => requests("/api/users/sam/block", "PUT").length > 0, "PUT block");
    expect(requests("/api/users/sam/block", "PUT").map((c) => c.url)).toEqual([`${SERVER}/api/users/sam/block`]);
    await waitFor(() => !document.querySelector(".pf-block-dialog"), "dialog closed");

    const placeholder = await waitFor(
      () => document.querySelector<HTMLElement>('.pf-blocked-item[data-blocked-item="reply:r1"]'),
      "collapsed reply placeholder",
    );
    expect(text(placeholder.querySelector("p"))).toBe("Hidden: you blocked @sam.");
    expect(text(document.body)).not.toContain(REPLY_BODY);
    const show = placeholder.querySelector<HTMLButtonElement>("button")!;
    expect(text(show)).toBe("Show reply");
    await waitFor(() => document.activeElement === show, "focus on Show reply");
    expectAllOnServer();
  });
});

describe.skipIf(!HAS_F040_UI)("F040 desktop: Settings, Muted (needs the F040 @webgame/ui build)", () => {
  it("#/settings: the post mute row reads Post by Kai and Unmute DELETEs the post mute", async () => {
    mutes = [
      {
        target: "post",
        game: null,
        threadId: null,
        post: { id: "p1", author: kaiRef },
        excerpt: "Kai's level editor tips.",
        path: "/p/p1",
        createdAt: "2026-12-10T09:00:00.000Z",
      },
    ];
    await mount("#/settings");
    const row = await waitFor(() => document.querySelector<HTMLElement>("li.pf-muted-list__row--post"), "post mute row");
    const link = row.querySelector<HTMLAnchorElement>("a.pf-muted-list__post")!;
    expect(text(link)).toBe("Post by Kai");
    expect(link.getAttribute("href")).toBe("#/p/p1");
    const list = requests("/api/notifications/mutes", "GET");
    expect(list.map((c) => c.url)).toContain(`${SERVER}/api/notifications/mutes`);

    const unmute = byLabel("Unmute post by Kai", row)!;
    expect(unmute).not.toBeNull();
    expect(text(unmute)).toBe("Unmute");
    await act(async () => unmute.click());
    await waitFor(() => requests("/api/notifications/mutes/posts/p1", "DELETE").length > 0, "DELETE post mute");
    expect(requests("/api/notifications/mutes/posts/p1", "DELETE").map((c) => c.url)).toEqual([
      `${SERVER}/api/notifications/mutes/posts/p1`,
    ]);
    await waitFor(() => !document.querySelector("li.pf-muted-list__row--post"), "row removed");
    expectAllOnServer();
  });
});

describe.skipIf(!HAS_F040_UI)("F040 desktop: postReplyHeart OS notification", () => {
  const EXCERPT = "Secret route through World 4";
  const item = {
    id: "93",
    kind: "postReplyHeart",
    mentionIn: null,
    actors: [samRef],
    actorCount: 1,
    eventCount: 1,
    game: null,
    commentId: null,
    excerpt: EXCERPT,
    ownsThread: false,
    creatorHeart: false,
    read: false,
    createdAt: "2026-12-02T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z",
    path: "/p/p1?reply=r1",
    threadId: null,
    collection: null,
    screenshot: null,
    postId: "p1",
  } as unknown as Notification;

  it("the OS notification body is the summary only, without the reply text", () => {
    const out = osNotificationsFor([item]);
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({ title: OS_NOTIFICATION_TITLE, body: "Sam hearted your reply" });
    expect(out[0].body).not.toContain("Secret");
    expect(out[0].body).not.toContain("World 4");
    expect(out[0].title).not.toContain("Secret");
  });
});
