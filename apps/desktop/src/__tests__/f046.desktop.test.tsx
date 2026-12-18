/**
 * F046 (@mentions) inside the desktop shell (docs/features/F046-mentions.md, § 0.14 and § 4 desktop-dev).
 * Verification only: no desktop source changes.
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia`, with Tauri mocked.
 *
 * Gated on the F046 @webgame/ui build (`useMentionAutocomplete` exported):
 * - On `#/p/p1` (a post by leo, body `Hi @mia and @sam, not @nobody`, `mentions: [mia, sam]`): `@mia` and `@sam` are
 *   in-app router links (`#/u/mia`, `#/u/sam`, same tab), `@nobody` is plain text, and clicking `@sam` navigates the
 *   hash router to `#/u/sam`.
 * - On `#/u/mia/posts`: typing `Hey @sa` in the focused composer sends
 *   `GET {server}/api/mention-suggestions?q=sa` only after the 150 ms debounce; the listbox `Suggested people` shows
 *   `sandra` (active) and `sam`; `ArrowDown` then `Enter` makes the value `Hey @sam ` and keeps focus in the textarea.
 * - A `mention` notification's OS notification body is the summary `Sam mentioned you in a post`, with no excerpt.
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

/** True once the built @webgame/ui contains F046 mentions. */
const HAS_F046_UI = "useMentionAutocomplete" in ui;
const SERVER = "http://192.168.1.5:8080";

const miaRef = { id: "u9", username: "mia", displayName: "Mia", avatarUrl: null };
const mia = { ...miaRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-01-01T00:00:00Z", role: "user" };
const samRef = { id: "u7", username: "sam", displayName: "Sam", avatarUrl: null };
const sam = { ...samRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-02-01T00:00:00Z", role: "user" };
const sandraRef = { id: "u8", username: "sandra", displayName: "Sandra", avatarUrl: null };
const leoRef = { id: "u2", username: "leo", displayName: "Leo", avatarUrl: null };

const POST_BODY = "Hi @mia and @sam, not @nobody";
const p1 = {
  id: "p1",
  author: leoRef,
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
  mentions: [miaRef, samRef],
};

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
      if (path === "/api/mention-suggestions") {
        return json({ items: [{ user: sandraRef, following: false }, { user: samRef, following: true }] });
      }
      if (path === "/api/users/mia") return json(profile(mia));
      if (path === "/api/users/sam") return json(profile(sam));
      if (/^\/api\/users\/(mia|sam)\/(posts|screenshots|collections|games)$/.test(path)) return json(empty);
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
const requests = (path: string, method: string) => calls.filter((c) => c.method === method && new URL(c.url).pathname === path);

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

describe.skipIf(!HAS_F046_UI)("F046 desktop: @mentions (needs the F046 @webgame/ui build)", () => {
  it("#/p/p1: resolved mentions are in-app hash links, unresolved ones are text, and @sam navigates to #/u/sam", async () => {
    await mount("#/p/p1");
    const body = await waitFor(() => document.querySelector<HTMLElement>(".pf-post-page .pf-post__body"), "post body");
    await waitFor(() => body.querySelector("a.pf-mention"), "mention links");
    expect(text(body)).toBe(POST_BODY);

    const links = Array.from(body.querySelectorAll<HTMLAnchorElement>("a.pf-mention"));
    expect(links.map((a) => [text(a), a.getAttribute("href")])).toEqual([
      ["@mia", "#/u/mia"],
      ["@sam", "#/u/sam"],
    ]);
    for (const a of links) {
      // An in-app router link: same tab, no rel, no extra accessible name.
      expect(a.getAttribute("target")).toBeNull();
      expect(a.getAttribute("rel")).toBeNull();
      expect(a.getAttribute("title")).toBeNull();
      expect(a.getAttribute("aria-label")).toBeNull();
    }
    // `@nobody` was not resolved by the server: plain text, no link of any kind.
    expect(Array.from(body.querySelectorAll("a")).some((a) => text(a).includes("nobody"))).toBe(false);
    expect(text(body)).toContain("@nobody");

    const samLink = links[1];
    await act(async () => samLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })));
    await waitFor(() => window.location.hash === "#/u/sam", "hash #/u/sam");
    await waitFor(() => requests("/api/users/sam", "GET").length > 0, "sam's profile load");
    expect(requests("/api/users/sam", "GET")[0].url).toBe(`${SERVER}/api/users/sam`);
    expectAllOnServer();
  });

  it("#/u/mia/posts: typing @sa suggests after the debounce; ArrowDown, Enter inserts '@sam ' and keeps focus", async () => {
    await mount("#/u/mia/posts");
    const label = await waitFor(
      () => Array.from(document.querySelectorAll<HTMLLabelElement>("label")).find((l) => text(l) === "Post text"),
      "Post text label",
    );
    const textarea = document.getElementById(label.htmlFor) as HTMLTextAreaElement;
    expect(textarea?.tagName).toBe("TEXTAREA");
    expect(textarea.getAttribute("aria-autocomplete")).toBe("list");

    // The list only opens while the textarea has focus.
    await act(async () => textarea.focus());
    expect(document.activeElement).toBe(textarea);
    await typeInto(textarea, "Hey @sa");
    // Debounced: nothing is sent straight away.
    expect(requests("/api/mention-suggestions", "GET")).toHaveLength(0);

    await waitFor(() => requests("/api/mention-suggestions", "GET").length > 0, "suggestions request");
    const sent = requests("/api/mention-suggestions", "GET");
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(`${SERVER}/api/mention-suggestions?q=sa`);

    const list = await waitFor(
      () => document.querySelector<HTMLUListElement>('ul.pf-mention-list[role="listbox"]'),
      "suggestion listbox",
    );
    expect(list.getAttribute("aria-label")).toBe("Suggested people");
    const options = Array.from(list.querySelectorAll<HTMLLIElement>('[role="option"]'));
    expect(options.map((o) => text(o.querySelector(".pf-mention-list__handle")))).toEqual(["@sandra", "@sam"]);
    expect(options.map((o) => o.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(textarea.getAttribute("aria-controls")).toBe(list.id);
    expect(textarea.getAttribute("aria-activedescendant")).toBe(options[0].id);

    await press(textarea, "ArrowDown");
    await waitFor(
      () => list.querySelectorAll('[role="option"]')[1]?.getAttribute("aria-selected") === "true",
      "sam active",
    );
    await press(textarea, "Enter");
    await waitFor(() => textarea.value === "Hey @sam ", "inserted mention");
    expect(textarea.value).toBe("Hey @sam ");
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe("Hey @sam ".length);
    await waitFor(() => !document.querySelector(".pf-mention-list"), "list closed");
    expectAllOnServer();
  });
});

describe.skipIf(!HAS_F046_UI)("F046 desktop: mention OS notification", () => {
  const EXCERPT = "Secret plans for World 4 with @mia";
  const item = {
    id: "92",
    kind: "mention",
    mentionIn: "post",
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
    path: "/p/p2",
    threadId: null,
    collection: null,
    screenshot: null,
    postId: "p2",
  } as unknown as Notification;

  it("the OS notification body is the summary only, without the post text", () => {
    const out = osNotificationsFor([item]);
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({ title: OS_NOTIFICATION_TITLE, body: "Sam mentioned you in a post" });
    expect(out[0].body).not.toContain("Secret");
    expect(out[0].body).not.toContain("World 4");
    expect(out[0].title).not.toContain("Secret");
  });
});
