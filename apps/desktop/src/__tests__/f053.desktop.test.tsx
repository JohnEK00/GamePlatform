/**
 * F053 (edit posts and replies) inside the desktop shell (docs/features/F053-edit-posts-and-replies.md, § 4
 * desktop-dev). Verification only: no desktop source changes.
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia`, with Tauri mocked.
 *
 * Gated on the F053 @webgame/ui build (`PostEditForm` exported). On `#/p/p1` (a post by mia, body `Helo world`,
 * `canEdit: true`, `editedAt: null`; reply r1 by mia with `canEdit: true`):
 * - `Edit your post` opens a textarea labelled `Post text` with value `Helo world`, focused;
 * - changing it to `Hello world` and `Save` sends `PATCH {server}/api/posts/p1` with
 *   `{ "body": "Hello world", "baseEditedAt": null }`; the card shows `Hello world` and `Edited`, the toast
 *   `Post updated` appears and focus returns to `Edit your post`;
 * - `Edit your reply`, then `Escape` closes the editor with no request and focus on `Edit your reply`;
 * - a 409 shows the conflict sentence in the form's alert and the editor stays open.
 *
 * With F056 (`ItemMenu` exported), `Edit your post` / `Edit your reply` are items of the item's More actions menu
 * (the test opens it first), and Save / Escape return focus to that `More actions for … by Mia` button instead.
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

/** True once the built @webgame/ui contains F053. */
const HAS_F053_UI = "PostEditForm" in ui;
const SERVER = "http://192.168.1.5:8080";
const CONFLICT = "This post was changed somewhere else. Close the editor and try again.";
const EDITED_AT = "2026-12-22T10:00:00.000Z";

const miaRef = { id: "u9", username: "mia", displayName: "Mia", avatarUrl: null };
const mia = { ...miaRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-01-01T00:00:00Z", role: "user" };

const REPLY_BODY = "Thanks everyone!";
const p1 = {
  id: "p1",
  author: miaRef,
  body: "Helo world",
  attachment: null,
  createdAt: "2026-12-22T09:00:00.000Z",
  canDelete: true,
  canEdit: true,
  editedAt: null,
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
  author: miaRef,
  replyTo: null,
  body: REPLY_BODY,
  createdAt: "2026-12-22T09:30:00.000Z",
  byPostAuthor: true,
  canDelete: true,
  canEdit: true,
  editedAt: null,
  path: "/p/p1?reply=r1",
  mentions: [],
  hearts: 0,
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

type Call = { method: string; url: string; body: string | null };
let calls: Call[] = [];
let patchConflict = false;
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
      if (path === "/api/notifications/unread-count") return json({ unread: 0, latestAt: null, pollAfterSecs: 60 });
      if (path === "/api/notifications/settings") return json(settings);
      if (path === "/api/notifications/mutes") return json({ items: [], total: 0 });
      if (path === "/api/users/me/blocks/ids") return json({ ids: [] });
      if (path === "/api/users/me/blocks") return json(empty);
      if (path === "/api/posts/p1" && method === "GET") return json(p1);
      if (path === "/api/posts/p1" && method === "PATCH") {
        if (patchConflict) return json({ error: { code: "conflict", message: CONFLICT } }, 409);
        const req = JSON.parse(body ?? "{}") as { body: string };
        return json({ ...p1, body: req.body, editedAt: EDITED_AT });
      }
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
const buttons = (scope: ParentNode = document) => Array.from(scope.querySelectorAll<HTMLButtonElement>("button"));
const byLabel = (label: string, scope: ParentNode = document) =>
  scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const byText = (label: string, scope: ParentNode = document) => buttons(scope).find((b) => text(b) === label);
const requests = (path: string, method: string) => calls.filter((c) => c.method === method && new URL(c.url).pathname === path);
const editForm = (name: string) => document.querySelector<HTMLFormElement>(`form[aria-label="${name}"]`);

/** The textarea of `form`, found through its (visually hidden) label. */
function labelledTextarea(form: HTMLFormElement, label: string): HTMLTextAreaElement | null {
  const l = Array.from(form.querySelectorAll("label")).find((x) => text(x) === label);
  const id = l?.getAttribute("for");
  return id ? form.querySelector<HTMLTextAreaElement>(`textarea[id="${id}"]`) : null;
}

/** Sets a React-controlled textarea's value and fires `input`. */
async function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Every fetch went to the configured server (nothing relative, nothing to the app origin). */
function expectAllOnServer() {
  expect(calls.length).toBeGreaterThan(0);
  for (const c of calls) expect(new URL(c.url).origin, c.url).toBe(SERVER);
}

/** True once the built @webgame/ui contains F056 (Edit moves into the item actions menu). */
const HAS_F056_UI = "ItemMenu" in ui;
const MORE_POST = "More actions for post by Mia";
const MORE_REPLY = "More actions for reply by Mia";
/** Opens the item's More actions menu when the built UI has F056; a no-op otherwise (the controls are inline). */
async function openItemMenu(label: string, scope: ParentNode = document) {
  const btn = scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (btn) await act(async () => btn.click());
}

async function openPostEditor() {
  await mount("#/p/p1");
  await waitFor(() => byLabel(MORE_POST) ?? (!HAS_F056_UI && byLabel("Edit your post")), "post actions");
  await openItemMenu(MORE_POST);
  const edit = await waitFor(() => byLabel("Edit your post"), "Edit your post");
  expect(text(edit)).toBe("Edit");
  await act(async () => edit.click());
  const form = await waitFor(() => editForm("Edit post"), "post editor");
  const area = labelledTextarea(form, "Post text");
  expect(area).not.toBeNull();
  return { form, area: area! };
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem(SERVER_STORAGE_KEY, SERVER);
  localStorage.setItem("webgame.token", "tok");
  m.isTauri.mockReturnValue(true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  Element.prototype.scrollIntoView = function () {};
  patchConflict = false;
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

describe.skipIf(!HAS_F053_UI)("F053 desktop: editing on the post page (needs the F053 @webgame/ui build)", () => {
  it("#/p/p1: Edit your post, change and Save PATCHes the server, shows Edited and the toast, focus back on Edit", async () => {
    const { form, area } = await openPostEditor();
    expect(area.value).toBe("Helo world");
    expect(document.activeElement).toBe(area);
    expect(text(document.body)).not.toContain("Edited");

    await typeInto(area, "Hello world");
    expect(requests("/api/posts/p1", "PATCH")).toHaveLength(0);
    await act(async () => byText("Save", form)!.click());
    await waitFor(() => requests("/api/posts/p1", "PATCH").length > 0, "PATCH post");
    const patches = requests("/api/posts/p1", "PATCH");
    expect(patches.map((c) => c.url)).toEqual([`${SERVER}/api/posts/p1`]);
    expect(JSON.parse(patches[0].body ?? "null")).toEqual({ body: "Hello world", baseEditedAt: null });

    await waitFor(() => !editForm("Edit post"), "post editor closed");
    const card = await waitFor(() => document.querySelector<HTMLElement>('article[data-post-id="p1"]'), "post card");
    expect(text(card)).toContain("Hello world");
    expect(text(card)).not.toContain("Helo world");
    const edited = card.querySelector<HTMLElement>(".pf-post__edited time");
    expect(edited).not.toBeNull();
    expect(text(edited)).toBe("Edited");
    expect(edited!.getAttribute("datetime")).toBe(EDITED_AT);
    await waitFor(() => text(document.body).includes("Post updated"), "Post updated toast");
    if (HAS_F056_UI) {
      await waitFor(() => document.activeElement === byLabel(MORE_POST, card), "focus on More actions for post by Mia");
    } else {
      await waitFor(() => document.activeElement === byLabel("Edit your post"), "focus on Edit your post");
    }
    expectAllOnServer();
  });

  it("#/p/p1: Edit your reply, then Escape closes the editor with no request and focus on Edit your reply", async () => {
    await mount("#/p/p1");
    const reply = await waitFor(() => document.querySelector<HTMLElement>("article#reply-r1"), "reply r1");
    await openItemMenu(MORE_REPLY, reply);
    const edit = await waitFor(() => byLabel("Edit your reply", reply), "Edit your reply");
    expect(text(edit)).toBe("Edit");
    const before = calls.length;

    await act(async () => edit.click());
    const form = await waitFor(() => editForm("Edit reply"), "reply editor");
    // The thread's own reply form uses the same label: query inside the Edit reply form only.
    const area = labelledTextarea(form, "Reply text")!;
    expect(area).not.toBeNull();
    expect(area.value).toBe(REPLY_BODY);
    expect(document.activeElement).toBe(area);

    await act(async () => {
      area.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await waitFor(() => !editForm("Edit reply"), "reply editor closed");
    if (HAS_F056_UI) {
      await waitFor(
        () => document.activeElement === byLabel(MORE_REPLY, document.querySelector("article#reply-r1") ?? document),
        "focus on More actions for reply by Mia",
      );
    } else {
      await waitFor(() => document.activeElement === byLabel("Edit your reply"), "focus on Edit your reply");
    }
    expect(calls.slice(before).filter((c) => c.method !== "GET")).toEqual([]);
    expect(calls.filter((c) => new URL(c.url).pathname.startsWith("/api/post-replies/"))).toEqual([]);
    expect(text(document.querySelector("article#reply-r1"))).toContain(REPLY_BODY);
    expectAllOnServer();
  });

  it("#/p/p1: a 409 shows the conflict sentence in the form's alert and the editor stays open", async () => {
    patchConflict = true;
    const { form, area } = await openPostEditor();
    await typeInto(area, "Hello world");
    await act(async () => byText("Save", form)!.click());
    await waitFor(() => requests("/api/posts/p1", "PATCH").length > 0, "PATCH post");
    const alert = await waitFor(() => editForm("Edit post")?.querySelector<HTMLElement>('[role="alert"]') ?? null, "alert");
    expect(text(alert)).toContain(CONFLICT);
    const still = editForm("Edit post")!;
    expect(still).not.toBeNull();
    expect(labelledTextarea(still, "Post text")!.value).toBe("Hello world");
    expect(text(document.body)).not.toContain("Post updated");
    expectAllOnServer();
  });
});
