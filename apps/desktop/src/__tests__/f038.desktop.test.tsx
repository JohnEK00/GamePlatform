/**
 * F038 (images in posts, with F039 composer 2) inside the desktop shell (docs/features/F038-images-in-posts-and-composer-2.md,
 * § 0.18 and § 4 desktop-dev). Verification only: no desktop source changes.
 *
 * The real `App` (HashRouter, the user-configured server `http://192.168.1.5:8080`) against a mocked server, signed in
 * as `mia`, with Tauri mocked and uploads going through a fake `XMLHttpRequest` (as in ApiClient.f038.test.ts).
 *
 * Gated on the F038 @webgame/ui build (`PostImages` exported):
 * - The `tauri.conf.json` CSP `img-src` allows full images and thumbnails on the server, and `blob:` previews.
 * - On `#/p/p1` (2 images, one with alt `Boss arena`): the cells are labelled `View image 1 of 2: Boss arena` and
 *   `View image 2 of 2`, and each thumbnail `src` is absolute on the server (`/media/post-images/…_t.jpg`) and passes
 *   `img-src`.
 * - The lightbox opens from the first cell with the h2 `Image 1 of 2` and the caption `Boss arena`; its `Open image`
 *   link is the absolute full-size URL with `target="_blank"` (so `external.rs` opens it in the system browser);
 *   Escape closes it and focus returns to the cell.
 * - On `#/u/mia/posts`: the composer has `Add images` and `Attach`; picking a file sends a multipart POST to
 *   `{server}/api/post-images` (field `image`, bearer token), the ready tile's preview is the server thumbnail, and
 *   Post sends the image id in `POST {server}/api/posts`.
 * - Drafts live under `webgame.posts.draft.{mia's user id}`: typing saves one, a stored draft is restored with
 *   `Draft restored.`, and `Discard draft` empties the textarea and removes the key.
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
import confRaw from "../../src-tauri/tauri.conf.json?raw";

/** True once the built @webgame/ui contains F038 post images. */
const HAS_F038_UI = "PostImages" in ui;
const SERVER = "http://192.168.1.5:8080";
const conf = JSON.parse(confRaw) as { app: { security: { csp: Record<string, string> } } };

/** CSP scheme / host source matching for the forms img-src uses (as in f015/f028.desktop.test.tsx). */
function imgAllowed(url: string): boolean {
  const u = new URL(url);
  return conf.app.security.csp["img-src"]
    .split(/\s+/)
    .filter(Boolean)
    .some((src) => {
      if (/^[a-z][a-z0-9+.-]*:$/i.test(src)) return u.protocol === src || (src === "http:" && u.protocol === "https:");
      if (src === "'self'") return false; // the app origin (tauri://localhost / http://tauri.localhost), not the server
      const m2 = /^(https?):\/\/([^/:]+)(?::(\d+|\*))?$/.exec(src);
      return !!m2 && `${m2[1]}:` === u.protocol && m2[2] === u.hostname && (m2[3] === "*" || (m2[3] ?? "") === u.port);
    });
}

const MIA_ID = "u9";
const DRAFT_KEY = `webgame.posts.draft.${MIA_ID}`;
const miaRef = { id: MIA_ID, username: "mia", displayName: "Mia", avatarUrl: null };
const mia = {
  ...miaRef,
  bannerUrl: null,
  bio: "",
  links: [],
  createdAt: "2026-01-01T00:00:00Z",
  role: "user",
};

const IMG_A = "0b1f6a3e-2c4d-4e5f-8a9b-0c1d2e3f4a5b";
const IMG_B = "1c2a7b4f-3d5e-4f60-9b0c-1d2e3f4a5b6c";
const images = [
  { id: IMG_A, imageUrl: `/media/post-images/${IMG_A}.jpg`, thumbUrl: `/media/post-images/${IMG_A}_t.jpg`, width: 1600, height: 900, alt: "Boss arena" },
  { id: IMG_B, imageUrl: `/media/post-images/${IMG_B}.png`, thumbUrl: `/media/post-images/${IMG_B}_t.jpg`, width: 800, height: 800, alt: "" },
];

function post(id: string, body: string, createdAt: string, imgs: unknown[] = []) {
  return {
    id,
    author: miaRef,
    body,
    attachment: null,
    createdAt,
    canDelete: true,
    path: `/p/${id}`,
    hearts: 0,
    myHeart: false,
    replyCount: 0,
    locked: false,
    pinned: false,
    images: imgs,
  };
}

const p1 = post("p1", "Boss fight screenshots.", "2026-12-01T12:00:00.000Z", images);

const UP_ID = "2d3b8c5a-4e6f-4071-8c1d-2e3f4a5b6c7d";
const uploaded = {
  id: UP_ID,
  imageUrl: `/media/post-images/${UP_ID}.png`,
  thumbUrl: `/media/post-images/${UP_ID}_t.jpg`,
  width: 1280,
  height: 720,
  expiresAt: "2026-12-14T12:00:00.000Z",
};

/** A fake XHR for `ApiClient.upload` (the same shape as packages/ui ApiClient.f038.test.ts). */
class FakeXhr {
  static all: FakeXhr[] = [];
  method = "";
  url = "";
  body: unknown = null;
  status = 0;
  statusText = "";
  responseText = "";
  headers: Record<string, string> = {};
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() {
    FakeXhr.all.push(this);
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  getResponseHeader() {
    return null;
  }
  abort() {
    this.onabort?.();
  }
  send(body: unknown) {
    this.body = body;
    this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 });
    this.status = 201;
    this.responseText = JSON.stringify(uploaded);
    setTimeout(() => this.onload?.(), 0);
  }
}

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
      const perPage = Number(u.searchParams.get("perPage") ?? 24);
      if (path === "/api/health") return json({ ok: true });
      if (path === "/api/auth/me") return json(mia);
      if (path === "/api/notifications/unread-count") return json({ unread: 0, latestAt: null, pollAfterSecs: 60 });
      if (path === "/api/posts/p1" && method === "GET") return json(p1);
      if (path === "/api/posts/p1/replies") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/posts" && method === "POST") {
        const req = JSON.parse(String(init?.body ?? "{}")) as { body: string };
        const imgs = [{ id: uploaded.id, imageUrl: uploaded.imageUrl, thumbUrl: uploaded.thumbUrl, width: uploaded.width, height: uploaded.height, alt: "" }];
        return json(post("p9", req.body, "2026-12-13T12:00:00.000Z", imgs), 201);
      }
      if (path.startsWith("/api/post-images/") && method === "DELETE") return new Response(null, { status: 204 });
      if (path === "/api/users/mia") {
        return json({
          user: mia,
          games: [],
          gamesTotal: 0,
          followers: 0,
          following: 0,
          isFollowing: false,
          stats: { plays: 0, achievements: 0, screenshots: 0, collections: 0, posts: 1 },
          pinnedPost: null,
        });
      }
      if (path === "/api/users/mia/posts") return json({ items: [p1], total: 1, page: 1, perPage });
      if (path === "/api/users/mia/screenshots") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/users/mia/collections") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/users/me/collections") return json([]);
      if (path === "/api/games") return json({ items: [], total: 0, page: 1, perPage });
      if (path === "/api/collections") return json({ items: [], total: 0, page: 1, perPage });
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
const byText = (label: string, scope: ParentNode = document) => buttons(scope).find((b) => text(b) === label || text(b).endsWith(` ${label}`));
const cell = (label: string) => document.querySelector<HTMLButtonElement>(`button.pf-post-images__cell[aria-label="${label}"]`);
const composer = () => document.querySelector<HTMLFormElement>('form[aria-label="New post"]');
const textarea = () => composer()?.querySelector<HTMLTextAreaElement>("textarea") ?? null;
const requests = (path: string, method: string) =>
  calls.filter((c) => c.method === method && new URL(c.url).pathname === path);

/** Types into a React-controlled textarea. */
async function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  localStorage.setItem(SERVER_STORAGE_KEY, SERVER);
  localStorage.setItem("webgame.token", "tok");
  m.isTauri.mockReturnValue(true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  Element.prototype.scrollIntoView = function () {};
  FakeXhr.all = [];
  vi.stubGlobal("XMLHttpRequest", FakeXhr as unknown as typeof XMLHttpRequest);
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

describe.skipIf(!HAS_F038_UI)("F038 desktop: images in posts and composer 2 (needs the F038 @webgame/ui build)", () => {
  it("the desktop CSP img-src allows post images and thumbnails on the server, and blob: previews", () => {
    for (const img of images) {
      expect(imgAllowed(`${SERVER}${img.thumbUrl}`)).toBe(true);
      expect(imgAllowed(`${SERVER}${img.imageUrl}`)).toBe(true);
    }
    expect(imgAllowed("blob:http://tauri.localhost/0b1f6a3e-2c4d-4e5f-8a9b-0c1d2e3f4a5b")).toBe(true);
  });

  it("#/p/p1 shows two labelled cells whose thumbnails are absolute on the server and pass img-src", async () => {
    await mount("#/p/p1");
    const first = await waitFor(() => cell("View image 1 of 2: Boss arena"), "first image cell");
    const second = cell("View image 2 of 2");
    expect(second).not.toBeNull();
    expect(requests("/api/posts/p1", "GET").map((c) => c.url)).toContain(`${SERVER}/api/posts/p1`);

    const grid = first.closest(".pf-post-images")!;
    expect(grid.getAttribute("data-count")).toBe("2");
    const imgs = Array.from(grid.querySelectorAll<HTMLImageElement>("img"));
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual([`${SERVER}${images[0].thumbUrl}`, `${SERVER}${images[1].thumbUrl}`]);
    for (const img of imgs) {
      expect(img.getAttribute("src")).toMatch(/^http:\/\/192\.168\.1\.5:8080\/media\/post-images\/[^/]+_t\.jpg$/);
      expect(imgAllowed(img.src)).toBe(true);
    }
  });

  it("the lightbox opens with 'Image 1 of 2' and the caption, Open image targets _blank, Escape returns focus to the cell", async () => {
    await mount("#/p/p1");
    const first = await waitFor(() => cell("View image 1 of 2: Boss arena"), "first image cell");
    first.focus();
    await act(async () => first.click());

    const dialog = await waitFor(() => document.querySelector<HTMLElement>('.pf-lightbox[role="dialog"]'), "lightbox");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const h2 = dialog.querySelector("h2")!;
    expect(text(h2)).toBe("Image 1 of 2");
    expect(dialog.getAttribute("aria-labelledby")).toBe(h2.id);
    expect(text(dialog.querySelector("figcaption"))).toBe("Boss arena");
    const full = dialog.querySelector<HTMLImageElement>("figure img")!;
    expect(full.getAttribute("src")).toBe(`${SERVER}${images[0].imageUrl}`);
    expect(imgAllowed(full.src)).toBe(true);

    const open = Array.from(dialog.querySelectorAll<HTMLAnchorElement>("a")).find((a) => text(a) === "Open image")!;
    expect(open).toBeDefined();
    expect(open.getAttribute("href")).toBe(`${SERVER}${images[0].imageUrl}`);
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.rel.split(/\s+/)).toContain("noopener");

    const active = (document.activeElement as HTMLElement | null) ?? dialog;
    await act(async () => {
      active.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await waitFor(() => !document.querySelector(".pf-lightbox"), "lightbox closed");
    await waitFor(() => document.activeElement === first, "focus back on the first cell");
  });

  it("#/u/mia/posts: the composer uploads through a multipart POST to {server}/api/post-images and posts the image id", async () => {
    await mount("#/u/mia/posts");
    const form = await waitFor(() => composer(), "composer");
    expect(byText("Add images", form)).toBeDefined();
    expect(byText("Attach", form)).toBeDefined();

    const input = form.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input.multiple).toBe(true);
    expect(input.accept).toBe("image/png,image/jpeg,image/webp");
    const file = new File([new Uint8Array([137, 80, 78, 71])], "arena.png", { type: "image/png" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await waitFor(() => FakeXhr.all.length > 0, "upload request");
    expect(FakeXhr.all).toHaveLength(1);
    const xhr = FakeXhr.all[0];
    expect(xhr.method).toBe("POST");
    expect(xhr.url).toBe(`${SERVER}/api/post-images`);
    expect(xhr.headers.Authorization).toBe("Bearer tok");
    expect(xhr.body).toBeInstanceOf(FormData);
    const sent = xhr.body as FormData;
    expect(Array.from(sent.keys())).toEqual(["image"]);
    expect((sent.get("image") as File).name).toBe("arena.png");

    const tile = await waitFor(() => form.querySelector<HTMLElement>('.pf-post-composer__image[data-state="ready"]'), "ready tile");
    const preview = tile.querySelector<HTMLImageElement>("img")!;
    expect(preview.getAttribute("src")).toBe(`${SERVER}${uploaded.thumbUrl}`);
    expect(imgAllowed(preview.src)).toBe(true);

    await typeInto(textarea()!, "Boss fight!");
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await waitFor(() => !submit.disabled, "Post enabled");
    await act(async () => submit.click());
    await waitFor(() => requests("/api/posts", "POST").length > 0, "POST /api/posts");
    const create = requests("/api/posts", "POST");
    expect(create.map((c) => c.url)).toEqual([`${SERVER}/api/posts`]);
    expect(JSON.parse(create[0].body!)).toEqual({ body: "Boss fight!", images: [{ id: UP_ID, alt: "" }] });
    await waitFor(() => textarea()?.value === "" && !form.querySelector(".pf-post-composer__image"), "composer cleared");
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    // A posted image is not deleted.
    expect(calls.filter((c) => c.method === "DELETE")).toEqual([]);
  });

  it("typing saves the draft under webgame.posts.draft.{mia's id}", async () => {
    await mount("#/u/mia/posts");
    const ta = await waitFor(() => textarea(), "composer textarea");
    await typeInto(ta, "Half a post");
    await waitFor(() => localStorage.getItem(DRAFT_KEY), "draft saved", 3000);
    const saved = JSON.parse(localStorage.getItem(DRAFT_KEY)!) as { v: number; body: string; attach: unknown; savedAt: string };
    expect(saved.v).toBe(1);
    expect(saved.body).toBe("Half a post");
    expect(saved.attach).toBeNull();
    expect(Number.isNaN(Date.parse(saved.savedAt))).toBe(false);
    expect(localStorage.getItem("webgame.posts.draft.mia")).toBeNull();
  });

  it("a stored draft is restored on #/u/mia/posts, and Discard draft empties the textarea and removes the key", async () => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ v: 1, body: "Draft from yesterday", attach: null, savedAt: new Date().toISOString() }));
    await mount("#/u/mia/posts");
    const ta = await waitFor(() => (textarea()?.value === "Draft from yesterday" ? textarea() : null), "restored draft");
    const form = composer()!;
    const note = form.querySelector(".pf-post-composer__draft")!;
    expect(text(note)).toMatch(/^Draft restored\./);

    const discard = byText("Discard draft", form)!;
    expect(discard).toBeDefined();
    await act(async () => discard.click());
    await waitFor(() => ta.value === "", "textarea emptied");
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(form.querySelector(".pf-post-composer__draft")).toBeNull();
    expect(document.activeElement).toBe(ta);
  });
});
