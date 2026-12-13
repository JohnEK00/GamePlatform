// F038: uploadPostImage and deletePostImage (docs/API.md section "F038 additions"). Kept ASCII-only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../api/client";
import type { PostImageUpload } from "../api/types";

const upload: PostImageUpload = {
  id: "i1",
  imageUrl: "/media/post-images/i1.png",
  thumbUrl: "/media/post-images/i1_t.jpg",
  width: 1600,
  height: 900,
  expiresAt: "2026-12-14T12:00:00.000Z",
};

class FakeXhr {
  static last: FakeXhr | null = null;
  static status = 201;
  static responseText = JSON.stringify(upload);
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
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  getResponseHeader(name: string) {
    return name === "Retry-After" ? "5" : null;
  }
  send(body: unknown) {
    this.body = body;
    this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 });
    this.status = FakeXhr.status;
    this.responseText = FakeXhr.responseText;
    setTimeout(() => this.onload?.(), 0);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeXhr.last = null;
  FakeXhr.status = 201;
  FakeXhr.responseText = JSON.stringify(upload);
});

describe("ApiClient F038", () => {
  it("uploadPostImage POSTs multipart field `image` to /api/post-images with progress", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr as unknown as typeof XMLHttpRequest);
    const client = new ApiClient({ baseUrl: "http://api.test/", token: "tok" });
    const progress = vi.fn();
    const file = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
    const res = await client.uploadPostImage(file, progress);
    const xhr = FakeXhr.last!;
    expect(xhr.method).toBe("POST");
    expect(xhr.url).toBe("http://api.test/api/post-images");
    expect(xhr.headers.Authorization).toBe("Bearer tok");
    const form = xhr.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(Array.from(form.keys())).toEqual(["image"]);
    expect((form.get("image") as File).name).toBe("shot.png");
    expect(progress).toHaveBeenCalledWith({ loaded: 5, total: 10, fraction: 0.5 });
    expect(progress).toHaveBeenLastCalledWith({ loaded: 1, total: 1, fraction: 1 });
    expect(res).toEqual(upload);
  });

  it("a nameless Blob is sent as `image`", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr as unknown as typeof XMLHttpRequest);
    const client = new ApiClient({ baseUrl: "http://api.test" });
    await client.uploadPostImage(new Blob([new Uint8Array([1])], { type: "image/png" }));
    expect(((FakeXhr.last!.body as FormData).get("image") as File).name).toBe("image");
  });

  it("a busy 503 rejects with the server message and retryAfter", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr as unknown as typeof XMLHttpRequest);
    FakeXhr.status = 503;
    FakeXhr.responseText = JSON.stringify({ error: { code: "unavailable", message: "The server is busy, try again in a few seconds" } });
    const client = new ApiClient({ baseUrl: "http://api.test" });
    const err = await client.uploadPostImage(new Blob([new Uint8Array([1])])).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(503);
    expect(err.message).toBe("The server is busy, try again in a few seconds");
    expect(err.retryAfter).toBe(5);
  });

  it("deletePostImage sends DELETE /api/post-images/{id} (encoded) and resolves on 204", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 204 }));
    const client = new ApiClient({ baseUrl: "http://api.test", fetch: fetchMock as unknown as typeof fetch });
    await expect(client.deletePostImage("a/b")).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://api.test/api/post-images/a%2Fb");
    expect(init!.method).toBe("DELETE");
  });

  it("deletePostImage 404 rejects with `Image not found`", async () => {
    const fetchMock = async () => new Response(JSON.stringify({ error: { code: "not_found", message: "Image not found" } }), { status: 404 });
    const client = new ApiClient({ baseUrl: "http://api.test", fetch: fetchMock as unknown as typeof fetch });
    const err = await client.deletePostImage("i1").catch((e) => e);
    expect(err.status).toBe(404);
    expect(err.message).toBe("Image not found");
  });

  it("createPost passes images through", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ id: "p1" }), { status: 201 }));
    const client = new ApiClient({ baseUrl: "http://api.test", fetch: fetchMock as unknown as typeof fetch });
    await client.createPost({ body: "", images: [{ id: "i1", alt: "Boss arena" }, { id: "i2", alt: "" }] });
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({ body: "", images: [{ id: "i1", alt: "Boss arena" }, { id: "i2", alt: "" }] });
  });
});
