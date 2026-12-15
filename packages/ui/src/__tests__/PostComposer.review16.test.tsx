// Review 16, M1 (pending uploads are cleaned up on pagehide and on the next mount) and L4 (leaving mid-post doesn't
// delete the post's own images). Kept ASCII-only.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { Post, PostImageUpload } from "../api/types";
import { PostComposer } from "../components/PostComposer";
import {
  addPendingImage,
  PAGE_OWNER,
  pendingLeftovers,
  POST_PENDING_STALE_MS,
  postPendingKey,
  readPendingImages,
  removePendingImages,
  touchPendingImages,
} from "../postPending";
import { deferred } from "./collectionFixtures";
import { miaRef, miaUser, post } from "./postFixtures";
import { makeClient, renderWith } from "./postRender";

const KEY = postPendingKey(miaUser.id);
const origCreate = URL.createObjectURL;
const origRevoke = URL.revokeObjectURL;
beforeEach(() => {
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:local-${++n}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  URL.createObjectURL = origCreate;
  URL.revokeObjectURL = origRevoke;
  vi.restoreAllMocks();
});

const up = (id: string): PostImageUpload => ({
  id,
  imageUrl: `/media/post-images/${id}.png`,
  thumbUrl: `/media/post-images/${id}_t.jpg`,
  width: 800,
  height: 600,
  expiresAt: "2026-12-16T12:00:00.000Z",
});
const png = (name: string) => new File([new Uint8Array(10)], name, { type: "image/png" });
const stored = () => readPendingImages(miaUser.id);
const storedIds = () => stored().map((e) => e.id);
const flush = () => act(async () => {});

function pageEvent(type: "pagehide" | "pageshow", persisted = false) {
  const e = new Event(type);
  Object.defineProperty(e, "persisted", { value: persisted });
  return e;
}

async function setup(opts: { del?: (id: string) => Promise<void> } = {}) {
  const client = makeClient(miaUser);
  const uploads: ReturnType<typeof deferred<PostImageUpload>>[] = [];
  const upload = vi.spyOn(client, "uploadPostImage").mockImplementation(() => {
    const d = deferred<PostImageUpload>();
    uploads.push(d);
    return d.promise;
  });
  const del = vi.spyOn(client, "deletePostImage").mockImplementation(opts.del ?? (async () => undefined));
  const create = vi.spyOn(client, "createPost").mockImplementation(async (req) => post("new", { body: req.body, author: miaRef, canDelete: true }));
  const utils = await renderWith(client, <PostComposer />, "/u/mia/posts", miaUser);
  const form = screen.getByRole("form", { name: "New post" });
  const fileInput = form.querySelector<HTMLInputElement>('input[type="file"]')!;
  const tiles = () => Array.from(form.querySelectorAll<HTMLElement>("li.pf-post-composer__image"));
  const pick = async (...files: File[]) => {
    await act(async () => {
      fireEvent.change(fileInput, { target: { files } });
    });
  };
  const resolve = async (i: number, id: string) => {
    await act(async () => {
      uploads[i].resolve(up(id));
    });
  };
  const submit = async () => {
    await act(async () => {
      fireEvent.submit(form);
    });
  };
  return { client, uploads, upload, del, create, utils, form, tiles, pick, resolve, submit };
}

describe("pending uploads are kept per user (review 16, M1)", () => {
  it("a ready upload is recorded under webgame.posts.pending.{userId}; a Remove deletes it and forgets it", async () => {
    const s = await setup();
    await s.pick(png("a.png"));
    await s.resolve(0, "i1");
    expect(KEY).toBe("webgame.posts.pending.u7");
    expect(stored()).toEqual([{ id: "i1", owner: PAGE_OWNER, at: expect.any(Number) }]);
    await act(async () => {
      fireEvent.click(within(s.tiles()[0]).getByRole("button", { name: "Remove image 1" }));
    });
    expect(s.del).toHaveBeenCalledWith("i1");
    await flush();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("pagehide deletes every unposted upload with keepalive and marks it as a leftover", async () => {
    let finish!: () => void;
    const s = await setup({ del: () => new Promise<void>((r) => (finish = r)) });
    await s.pick(png("a.png"), png("b.png"));
    await s.resolve(0, "i1");
    await s.resolve(1, "i2");
    await act(async () => {
      window.dispatchEvent(pageEvent("pagehide"));
    });
    expect(s.del.mock.calls).toEqual([
      ["i1", { keepalive: true }],
      ["i2", { keepalive: true }],
    ]);
    // Until the server confirms, the entries stay, marked as gone (at 0) so the next mount deletes them at once.
    expect(stored().map((e) => e.at)).toEqual([0, 0]);
    await act(async () => finish());
    await flush();
    expect(storedIds()).not.toContain("i2");
  });

  it("a page restored from the back/forward cache uploads the deleted images again", async () => {
    const s = await setup();
    await s.pick(png("a.png"));
    await s.resolve(0, "i1");
    await act(async () => {
      window.dispatchEvent(pageEvent("pagehide"));
    });
    await act(async () => {
      window.dispatchEvent(pageEvent("pageshow", true));
    });
    expect(s.upload).toHaveBeenCalledTimes(2);
    expect(s.tiles()[0].getAttribute("data-state")).toBe("uploading");
    await s.resolve(1, "i9");
    expect(s.tiles()[0].getAttribute("data-state")).toBe("ready");
    expect(storedIds()).toEqual(["i9"]);
  });

  it("remount after an unclean exit frees the cap: leftovers are deleted on mount, another tab's fresh ones are not", async () => {
    const now = Date.now();
    localStorage.setItem(
      KEY,
      JSON.stringify({
        v: 1,
        items: [
          { id: "old1", owner: "crashed-page", at: now - POST_PENDING_STALE_MS - 1 },
          { id: "old2", owner: "reloaded-page", at: 0 },
          { id: "live", owner: "other-tab", at: now },
        ],
      }),
    );
    const s = await setup();
    await flush();
    expect(s.del.mock.calls.map((c) => c[0]).sort()).toEqual(["old1", "old2"]);
    expect(storedIds()).toEqual(["live"]);
  });

  it("a failed delete keeps the id for next time; a 404 (already gone or evicted) forgets it", async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        v: 1,
        items: [
          { id: "net", owner: "x", at: 0 },
          { id: "gone", owner: "x", at: 0 },
        ],
      }),
    );
    await setup({
      del: async (id) => {
        throw id === "gone" ? new ApiError("not_found", "Image not found", 404) : new TypeError("Failed to fetch");
      },
    });
    await flush();
    expect(storedIds()).toEqual(["net"]);
  });

  it("posting clears the key", async () => {
    const s = await setup();
    await s.pick(png("a.png"));
    await s.resolve(0, "i1");
    expect(localStorage.getItem(KEY)).not.toBeNull();
    await s.submit();
    expect(s.create).toHaveBeenCalledWith({ body: "", images: [{ id: "i1", alt: "" }] });
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(s.del).not.toHaveBeenCalled();
  });

  it("an older server's 8-pending 422 sweeps the leftovers so Retry can work", async () => {
    const s = await setup();
    // Written after the mount sweep, as by a page that crashed meanwhile.
    localStorage.setItem(KEY, JSON.stringify({ v: 1, items: [{ id: "left", owner: "x", at: 0 }] }));
    await s.pick(png("a.png"));
    await act(async () => {
      s.uploads[0].reject(new ApiError("validation", "You have 8 images waiting to be posted; post or remove some first", 422));
    });
    expect(s.del).toHaveBeenCalledWith("left");
    expect(within(s.tiles()[0]).getByRole("button", { name: "Retry uploading image 1" })).toBeTruthy();
  });

  it("an upload the server dropped (evicted or expired) turns its tile into a failed one with Retry", async () => {
    const s = await setup();
    s.create.mockRejectedValueOnce(new ApiError("validation", "Image 2 is no longer available; upload it again", 422));
    await s.pick(png("a.png"), png("b.png"));
    await s.resolve(0, "i1");
    await s.resolve(1, "i2");
    await s.submit();
    expect(within(s.form).getByRole("alert").textContent).toBe("Image 2 is no longer available; upload it again");
    expect(s.tiles().map((t) => t.getAttribute("data-state"))).toEqual(["ready", "failed"]);
    expect(storedIds()).toEqual(["i1"]);
    await act(async () => {
      fireEvent.click(within(s.tiles()[1]).getByRole("button", { name: "Retry uploading image 2" }));
    });
    await s.resolve(2, "i3");
    expect(s.tiles().map((t) => t.getAttribute("data-state"))).toEqual(["ready", "ready"]);
  });
});

describe("leaving while Post is in flight (review 16, L4)", () => {
  it("unmount during a pending createPost sends no DELETE; a success forgets the ids", async () => {
    const s = await setup();
    const d = deferred<Post>();
    s.create.mockReturnValueOnce(d.promise);
    await s.pick(png("a.png"));
    await s.resolve(0, "i1");
    await s.submit();
    s.utils.unmount();
    expect(s.del).not.toHaveBeenCalled();
    await act(async () => d.resolve(post("new", { author: miaRef })));
    expect(s.del).not.toHaveBeenCalled();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("unmount during a pending createPost deletes the images once the post fails", async () => {
    const s = await setup();
    const d = deferred<Post>();
    s.create.mockReturnValueOnce(d.promise);
    await s.pick(png("a.png"), png("b.png"));
    await s.resolve(0, "i1");
    await s.resolve(1, "i2");
    await s.submit();
    s.utils.unmount();
    expect(s.del).not.toHaveBeenCalled();
    await act(async () => d.reject(new ApiError("internal", "Boom", 500)));
    expect(s.del.mock.calls.map((c) => c[0])).toEqual(["i1", "i2"]);
  });

  it("pagehide during a pending createPost leaves its images alone until it settles", async () => {
    const s = await setup();
    const d = deferred<Post>();
    s.create.mockReturnValueOnce(d.promise);
    await s.pick(png("a.png"));
    await s.resolve(0, "i1");
    await s.submit();
    await act(async () => {
      window.dispatchEvent(pageEvent("pagehide"));
    });
    expect(s.del).not.toHaveBeenCalled();
    await act(async () => d.reject(new ApiError("internal", "Boom", 500)));
    expect(s.del).toHaveBeenCalledWith("i1", { keepalive: true });
  });

  it("a failure while the page is visible keeps the tiles and their uploads", async () => {
    const s = await setup();
    const d = deferred<Post>();
    s.create.mockReturnValueOnce(d.promise);
    await s.pick(png("a.png"));
    await s.resolve(0, "i1");
    await s.submit();
    await act(async () => d.reject(new ApiError("internal", "Boom", 500)));
    expect(s.del).not.toHaveBeenCalled();
    expect(s.tiles()[0].getAttribute("data-state")).toBe("ready");
    expect(storedIds()).toEqual(["i1"]);
  });
});

describe("postPending storage", () => {
  it("guards bad data, dedupes, touches only this page's entries, and removes the key when empty", () => {
    localStorage.setItem(KEY, "{not json");
    expect(readPendingImages(miaUser.id)).toEqual([]);
    localStorage.setItem(KEY, JSON.stringify({ v: 2, items: [] }));
    expect(readPendingImages(miaUser.id)).toEqual([]);
    localStorage.setItem(KEY, JSON.stringify({ v: 1, items: [{ id: "a", owner: "o", at: 1 }, { id: "a", owner: "o", at: 2 }, { id: 5 }, { id: "b", owner: "o2", at: 3 }] }));
    expect(storedIds()).toEqual(["a", "b"]);
    addPendingImage(miaUser.id, "c", 100);
    touchPendingImages(miaUser.id, ["a", "c"], 200);
    expect(stored()).toEqual([
      { id: "a", owner: "o", at: 1 },
      { id: "b", owner: "o2", at: 3 },
      { id: "c", owner: PAGE_OWNER, at: 200 },
    ]);
    removePendingImages(miaUser.id, ["a", "b", "c"]);
    expect(localStorage.getItem(KEY)).toBeNull();
    // No user: nothing is written.
    addPendingImage("", "z");
    expect(localStorage.length).toBe(0);
  });

  it("storage failures never throw", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    expect(() => addPendingImage(miaUser.id, "x")).not.toThrow();
    expect(readPendingImages(miaUser.id)).toEqual([]);
    get.mockRestore();
    expect(() => addPendingImage(miaUser.id, "x")).not.toThrow();
    set.mockRestore();
  });

  it("pendingLeftovers: this page's and stale entries now; fresh foreign ones later; held ones never", () => {
    const now = 1_000_000;
    const r = pendingLeftovers(
      [
        { id: "mine", owner: PAGE_OWNER, at: now },
        { id: "held", owner: PAGE_OWNER, at: now },
        { id: "stale", owner: "x", at: now - POST_PENDING_STALE_MS },
        { id: "fresh", owner: "y", at: now - 10_000 },
      ],
      new Set(["held"]),
      now,
    );
    expect(r.ids).toEqual(["mine", "stale"]);
    expect(r.recheckIn).toBe(POST_PENDING_STALE_MS - 10_000);
  });

  it("deletePostImage({ keepalive: true }) sends fetch keepalive", async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    const client = new ApiClient({ baseUrl: "http://api.test", fetch: f as unknown as typeof fetch });
    await client.deletePostImage("i1", { keepalive: true });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://api.test/api/post-images/i1");
    expect(init.method).toBe("DELETE");
    expect(init.keepalive).toBe(true);
    await client.deletePostImage("i2");
    expect((f.mock.calls[1] as unknown as [string, RequestInit])[1].keepalive).toBeUndefined();
  });
});
