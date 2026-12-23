/**
 * F059 (follow tags) inside the desktop shell (docs/features/F059-follow-tags.md, § 4 desktop-dev). Verification
 * only: no desktop source changes.
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia`, with Tauri mocked.
 *
 * Gated on the F059 @webgame/ui build (`FollowTagButton` exported):
 * - Tag page: `#/tags/puzzle` shows `button.pf-follow-tag` (`Follow #puzzle`) in the page head. Clicking it sends
 *   `PUT {server}/api/tags/puzzle/follow`; the button turns `data-following="true"`, keeps focus, reads
 *   `Unfollow #puzzle`, and the toast `Following #puzzle` shows.
 * - Settings: `section#pf-followed-tags` lists `#puzzle`; its `Unfollow #puzzle` sends
 *   `DELETE {server}/api/tags/puzzle/follow`, the row goes and focus moves to the panel heading.
 * - Feed: `reason: "tag"` items show `From #puzzle` (post, `p.pf-post__context`) and `From #retro` (game,
 *   `.pf-feeditem__tag`), linking to the tag pages.
 * - Signed out: the button shows `Follow #puzzle` and opens the login route with `next=/tags/puzzle`.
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

/** True once the built @webgame/ui contains F059 (follow tags). */
const HAS_F059_UI = "FollowTagButton" in ui;
const SERVER = "http://192.168.1.5:8080";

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

const retroGame = {
  id: "g7",
  title: "Neon Run",
  description: "",
  tags: ["retro"],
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
};

const feedBase = {
  version: null,
  score: null,
  achievement: null,
  collection: null,
  screenshots: null,
};
const tagPostItem = {
  ...feedBase,
  id: "52",
  kind: "postCreated",
  actor: kaiRef,
  game: null,
  reason: "tag",
  tag: "puzzle",
  createdAt: t1.createdAt,
  post: t1,
};
const tagGameItem = {
  ...feedBase,
  id: "48",
  kind: "gamePublished",
  actor: kaiRef,
  game: retroGame,
  reason: "tag",
  tag: "retro",
  createdAt: retroGame.createdAt,
  version: 1,
};

type Call = { method: string; url: string; body: string | null };
let calls: Call[] = [];
/** The server's followed tags for mia (newest first). */
let followed: { tag: string; followedAt: string }[] = [];
let root: Root | null = null;
let host: HTMLDivElement | null = null;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function installServer(signedIn = true) {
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
      const unauthorized = () => json({ error: { code: "unauthorized", message: "Sign in required" } }, 401);
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return signedIn ? json(mia) : unauthorized();
      if (path === "/api/users/me/followed-tags" && method === "GET") {
        return signedIn ? json({ items: followed, max: 50 }) : unauthorized();
      }
      const follow = /^\/api\/tags\/([^/]+)\/follow$/.exec(path);
      if (follow && (method === "PUT" || method === "DELETE")) {
        if (!signedIn) return unauthorized();
        const tag = decodeURIComponent(follow[1]);
        followed = followed.filter((f) => f.tag !== tag);
        if (method === "PUT") followed.unshift({ tag, followedAt: "2026-12-23T10:00:00.000Z" });
        return json({ tag, following: method === "PUT" });
      }
      if (path === "/api/notifications/unread-count") return json({ unread: 0, latestAt: null, pollAfterSecs: 60 });
      if (path === "/api/notifications/mutes") return json({ items: [], total: 0 });
      if (path === "/api/users/me/blocks/ids") return json({ ids: [] });
      if (path === "/api/users/me/blocks") return json(empty);
      if (path === "/api/feed") return json({ items: [tagPostItem, tagGameItem], nextCursor: null });
      if (path === "/api/feed/suggestions") return json([]);
      if (path === "/api/tags/puzzle/posts" && method === "GET") return json({ items: [t1], nextCursor: null });
      if (path === "/api/tags/puzzle/collections") return json({ items: [], total: 0, page, perPage: 12 });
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
  calls.filter((c) => c.method === method && new URL(c.url).pathname === path);
const clickLink = (a: HTMLElement) =>
  act(async () => {
    a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  });
const toastsText = () =>
  Array.from(document.querySelectorAll(".pf-toast, [role='status'], [role='alert']"))
    .map((t) => text(t))
    .join(" | ");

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
  followed = [];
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

describe.skipIf(!HAS_F059_UI)("F059 desktop: follow tags (needs the F059 @webgame/ui build)", () => {
  it("#/tags/puzzle: Follow #puzzle PUTs to the configured server, turns Following, keeps focus and toasts", async () => {
    await mount("#/tags/puzzle");
    const button = await waitFor(
      () => document.querySelector<HTMLButtonElement>("main .pf-pagehead button.pf-follow-tag"),
      "Follow #puzzle button",
    );
    expect(button.getAttribute("aria-label")).toBe("Follow #puzzle");
    expect(button.getAttribute("data-following")).toBe("false");
    expect(button.classList.contains("pf-btn--primary")).toBe(true);
    expect(text(button)).toBe("+Follow");
    expect(requests("/api/users/me/followed-tags").map((c) => c.url)).toEqual([`${SERVER}/api/users/me/followed-tags`]);
    // Before Copy link in the header actions.
    const copy = Array.from(button.parentElement!.querySelectorAll("button")).find((b) => /Copy link/.test(text(b)));
    expect(copy, "Copy link next to Follow").toBeDefined();
    expect(button.compareDocumentPosition(copy!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await act(async () => button.focus());
    await act(async () => button.click());
    await waitFor(() => requests("/api/tags/puzzle/follow", "PUT").length > 0, "PUT follow");
    expect(requests("/api/tags/puzzle/follow", "PUT").map((c) => c.url)).toEqual([`${SERVER}/api/tags/puzzle/follow`]);

    await waitFor(() => button.getAttribute("data-following") === "true", "data-following true");
    await waitFor(() => button.getAttribute("aria-busy") === null, "request settled");
    expect(button.isConnected).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(button.disabled).toBe(false);
    expect(button.classList.contains("is-following")).toBe(true);
    expect(button.classList.contains("pf-btn--ghost")).toBe(true);
    // Focused: the text and name read Unfollow.
    expect(button.getAttribute("aria-label")).toBe("Unfollow #puzzle");
    expect(text(button)).toBe("Unfollow");
    await waitFor(() => toastsText().includes("Following #puzzle"), "Following #puzzle toast");
    expect(toastsText()).toContain("New posts and games with #puzzle will show in your feed.");
    expect(requests("/api/tags/puzzle/follow", "DELETE")).toHaveLength(0);
    expectAllOnServer();
  });

  it("#/settings: Followed tags lists #puzzle; Unfollow DELETEs, the row goes and focus moves to the heading", async () => {
    followed = [{ tag: "puzzle", followedAt: "2026-12-20T09:00:00.000Z" }];
    await mount("#/settings");
    const section = await waitFor(() => document.querySelector<HTMLElement>("section#pf-followed-tags"), "Followed tags panel");
    const heading = section.querySelector<HTMLHeadingElement>("h2#pf-followed-tags-title")!;
    expect(text(heading)).toBe("Followed tags");
    const row = await waitFor(
      () => section.querySelector<HTMLLIElement>('li.pf-followed-tags__row[data-tag="puzzle"]'),
      "#puzzle row",
    );
    const link = row.querySelector<HTMLAnchorElement>("a.pf-followed-tags__tag")!;
    expect(text(link)).toBe("#puzzle");
    expect(link.getAttribute("href")).toBe("#/tags/puzzle");
    expect(text(section.querySelector(".pf-followed-tags__count"))).toBe("1 of 50 tags");
    expect(requests("/api/users/me/followed-tags").map((c) => c.url)).toContain(`${SERVER}/api/users/me/followed-tags`);

    const unfollow = row.querySelector<HTMLButtonElement>("button.pf-followed-tags__unfollow")!;
    expect(unfollow.getAttribute("aria-label")).toBe("Unfollow #puzzle");
    expect(text(unfollow)).toBe("Unfollow");
    await act(async () => unfollow.focus());
    await act(async () => unfollow.click());
    await waitFor(() => requests("/api/tags/puzzle/follow", "DELETE").length > 0, "DELETE follow");
    expect(requests("/api/tags/puzzle/follow", "DELETE").map((c) => c.url)).toEqual([`${SERVER}/api/tags/puzzle/follow`]);

    await waitFor(() => !section.querySelector("li.pf-followed-tags__row"), "row removed");
    await waitFor(() => document.activeElement === heading, "focus on the panel heading");
    await waitFor(() => toastsText().includes("Unfollowed #puzzle"), "Unfollowed toast");
    expect(text(section)).toContain("You don't follow any tags yet.");
    expectAllOnServer();
  });

  it("#/feed: reason tag items show From #puzzle (post) and From #retro (game), linking to the tag pages", async () => {
    await mount("#/feed");
    const context = await waitFor(() => document.querySelector<HTMLElement>("main p.pf-post__context"), "post context line");
    expect(text(context)).toBe("From #puzzle");
    const postLink = context.querySelector<HTMLAnchorElement>("a")!;
    expect(postLink.getAttribute("href")).toBe("#/tags/puzzle");

    const label = await waitFor(
      () =>
        Array.from(document.querySelectorAll<HTMLElement>("main .pf-feeditem__tag")).find((e) => text(e) === "From #retro"),
      "game From #retro label",
    );
    const gameLink = label.querySelector<HTMLAnchorElement>("a")!;
    expect(gameLink.getAttribute("href")).toBe("#/tags/retro");
    expect(text(document.querySelector("main"))).not.toContain("From your favorites");

    await clickLink(gameLink);
    await waitFor(() => window.location.hash === "#/tags/retro", "hash #/tags/retro");
    expectAllOnServer();
  });

  it("signed out: #/tags/puzzle shows Follow #puzzle, which opens the login route with next=/tags/puzzle", async () => {
    localStorage.removeItem("webgame.token");
    installServer(false);
    await mount("#/tags/puzzle");
    const button = await waitFor(
      () => document.querySelector<HTMLButtonElement>("main .pf-pagehead button.pf-follow-tag"),
      "Follow #puzzle button",
    );
    expect(button.getAttribute("aria-label")).toBe("Follow #puzzle");
    expect(button.getAttribute("data-following")).toBe("false");
    await act(async () => button.click());
    await waitFor(() => window.location.hash.startsWith("#/login"), "login route");
    const q = new URLSearchParams(window.location.hash.slice(window.location.hash.indexOf("?") + 1));
    expect(q.get("next")).toBe("/tags/puzzle");
    expect(requests("/api/tags/puzzle/follow", "PUT")).toHaveLength(0);
    expect(requests("/api/users/me/followed-tags")).toHaveLength(0);
    expectAllOnServer();
  });
});
