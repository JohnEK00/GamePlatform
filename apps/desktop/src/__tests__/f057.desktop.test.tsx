/**
 * F057 (edit comments) inside the desktop shell (docs/features/F055-saved-posts-and-comment-edits.md, § 4 desktop-dev
 * item 5).
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia`, with Tauri mocked. On `#/games/g1` (Kai's game) the comment list holds `c1` by mia with `canEdit: true` and
 * `editedAt: null`.
 *
 * Gated on the F057 @webgame/ui build (`CommentEditForm` exported):
 * - `More actions for comment by Mia` → `Edit your comment` swaps the body for a textarea labelled `Comment text`
 *   holding the body, with focus.
 * - Save sends `PATCH {server}/api/comments/c1` with `{ body, baseEditedAt: null }`; the comment shows the new text and
 *   `Edited`, the toast `Comment updated` appears, and focus is on `#more-btn-c1`.
 * - A 409 shows the server's sentence in the form's alert and the editor stays open.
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

/** True once the built @webgame/ui contains F057 (the comment editor). */
const HAS_F057_UI = "CommentEditForm" in ui;
const SERVER = "http://192.168.1.5:8080";
const MORE_COMMENT = "More actions for comment by Mia";
const ORIGINAL = "Grat game @sma";
const EDITED = "Great game, the boss fight is brilliant.";
const CONFLICT = "This comment was changed somewhere else. Close the editor and try again.";
const EDITED_AT = "2026-12-22T08:30:00.000Z";

const miaRef = { id: "u9", username: "mia", displayName: "Mia", avatarUrl: null };
const mia = { ...miaRef, bannerUrl: null, bio: "", links: [], createdAt: "2026-01-01T00:00:00Z", role: "user" };
const kaiRef = { id: "u3", username: "kai", displayName: "Kai", avatarUrl: null };

const game = {
  id: "g1",
  title: "Kiln Clash",
  description: "Fire away.",
  tags: [],
  owner: kaiRef,
  thumbnailUrl: null,
  plays: 0,
  ratingAvg: 0,
  ratingCount: 0,
  published: true,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-03-01T00:00:00Z",
  favorites: 0,
  playsWeek: 0,
  lastUpdatedAt: "2026-03-01T00:00:00Z",
  width: 320,
  height: 240,
  version: 1,
  entry: "main.js",
  playUrl: "/play/g1",
  myRating: null,
  isOwner: false,
  isFavorite: false,
  achievements: [],
  leaderboard: { order: "desc", format: "number", label: "" },
  commentSettings: { mode: "on", slowModeSecs: 0 },
};

const c1 = {
  id: "c1",
  gameId: "g1",
  author: miaRef,
  body: ORIGINAL,
  createdAt: new Date(Date.now() - 60_000).toISOString(),
  parentId: null,
  replyTo: null,
  isCreator: false,
  hearts: 0,
  myHeart: false,
  creatorHeart: false,
  canDelete: true,
  pinned: false,
  locked: false,
  canModerate: false,
  replies: [],
  replyCount: 0,
  mentions: [],
  threadMuted: false,
  canEdit: true,
  editedAt: null,
};

type Call = { method: string; url: string; body: unknown };
let calls: Call[] = [];
let patchStatus = 200;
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
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      const u = new URL(url);
      const path = u.pathname;
      const page = Number(u.searchParams.get("page") ?? 1);
      const perPage = Number(u.searchParams.get("perPage") ?? 24);
      const empty = { items: [], total: 0, page, perPage };
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return json(mia);
      if (path === "/api/notifications/unread-count") return json({ unread: 0, latestAt: null, pollAfterSecs: 60 });
      if (path === "/api/users/me/blocks/ids") return json({ ids: [] });
      if (path === "/api/games/g1" && method === "GET") return json(game);
      if (path === "/api/games/g1/comments" && method === "GET") {
        return json({
          items: [c1],
          total: 1,
          totalAll: 1,
          page: 1,
          perPage: 20,
          pinned: null,
          settings: { mode: "on", slowModeSecs: 0, canManage: false, waitSecs: 0 },
        });
      }
      if (path === "/api/games/g1/posts" && method === "GET") return json(empty);
      if (path === "/api/comments/c1" && method === "PATCH") {
        if (patchStatus === 409) return json({ error: { code: "conflict", message: CONFLICT } }, 409);
        const b = body as { body: string };
        return json({ ...c1, body: b.body, editedAt: EDITED_AT });
      }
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
const patches = () => calls.filter((c) => c.method === "PATCH");

/** Opens the item's More actions menu (F056). */
async function openItemMenu(label: string, scope: ParentNode = document) {
  const btn = scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (btn) await act(async () => btn.click());
}

/** Types into a React-controlled textarea (the native setter, then an input event). */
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

/** Mounts `#/games/g1`, opens Mia's comment menu and chooses `Edit your comment`. */
async function openEditor() {
  await mount("#/games/g1");
  const article = await waitFor(() => document.querySelector<HTMLElement>("article#comment-c1"), "comment c1");
  await waitFor(() => byLabel(MORE_COMMENT, article), MORE_COMMENT);
  expect(article.querySelector(".pf-comment__edited")).toBeNull();

  await openItemMenu(MORE_COMMENT, article);
  const menu = await waitFor(() => article.querySelector<HTMLElement>('[role="menu"]'), "comment menu");
  const edit = menuItems(menu).find((b) => b.getAttribute("aria-label") === "Edit your comment");
  expect(edit).toBeDefined();
  expect(text(edit)).toBe("Edit");
  await act(async () => edit!.click());

  const field = await waitFor(() => article.querySelector<HTMLTextAreaElement>("textarea#comment-edit-c1"), "edit textarea");
  const form = field.closest("form")!;
  expect(form.getAttribute("aria-label")).toBe("Edit comment");
  return { article, field, form };
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem(SERVER_STORAGE_KEY, SERVER);
  localStorage.setItem("webgame.token", "tok");
  m.isTauri.mockReturnValue(true);
  patchStatus = 200;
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

describe.skipIf(!HAS_F057_UI)("F057 desktop: edit a comment on #/games/g1 (needs the F057 @webgame/ui build)", () => {
  it("Edit your comment opens a focused textarea labelled Comment text holding the body", async () => {
    const { article, field } = await openEditor();
    expect(field.value).toBe(ORIGINAL);
    expect(text(article.querySelector(`label[for="${field.id}"]`))).toBe("Comment text");
    await waitFor(() => document.activeElement === field, "focus in the textarea");
    expect(article.querySelector(".pf-comment__actions")).toBeNull();
    expect(patches()).toEqual([]);
  });

  it("Save sends PATCH to the configured server; the comment shows the new text and Edited, focus on its More actions", async () => {
    const { article, field, form } = await openEditor();
    await typeInto(field, EDITED);
    const save = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(text(save)).toBe("Save");
    await act(async () => save.click());

    await waitFor(() => patches().length > 0, "PATCH request");
    expect(patches()).toEqual([
      { method: "PATCH", url: `${SERVER}/api/comments/c1`, body: { body: EDITED, baseEditedAt: null } },
    ]);
    await waitFor(() => !article.querySelector("textarea#comment-edit-c1"), "editor closed");
    expect(text(article)).toContain(EDITED);
    expect(text(article)).not.toContain(ORIGINAL);
    expect(text(article.querySelector(".pf-comment__edited time"))).toBe("Edited");
    await waitFor(() => text(document.body).includes("Comment updated"), "Comment updated toast");
    await waitFor(() => document.activeElement === document.getElementById("more-btn-c1"), "focus on #more-btn-c1");
    expect(window.location.hash).toBe("#/games/g1");
    expectAllOnServer();
  });

  it("a 409 shows the conflict sentence in the form's alert and keeps the editor open", async () => {
    patchStatus = 409;
    const { article, field, form } = await openEditor();
    await typeInto(field, EDITED);
    await act(async () => form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());

    await waitFor(() => patches().length > 0, "PATCH request");
    expect(patches()[0].url).toBe(`${SERVER}/api/comments/c1`);
    const alert = await waitFor(() => form.querySelector<HTMLElement>('[role="alert"]'), "form alert");
    expect(text(alert)).toBe(CONFLICT);
    expect(article.querySelector("textarea#comment-edit-c1")).toBe(field);
    expect(field.value).toBe(EDITED);
    expect(article.querySelector(".pf-comment__edited")).toBeNull();
    expect(text(document.body)).not.toContain("Comment updated");
    expectAllOnServer();
  });
});
