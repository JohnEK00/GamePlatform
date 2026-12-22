// F054: listTagPosts and tagSuggestions (method, path, encoding, query). ASCII only.
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";

function makeClient(body: unknown) {
  const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
  const client = new ApiClient({ baseUrl: "http://api.test", token: "tok", fetch: fetchMock as unknown as typeof fetch });
  const call = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i];
    return { url: String(url), method: init?.method ?? "GET", body: init?.body };
  };
  return { client, call, fetchMock };
}

describe("ApiClient F054", () => {
  it("listTagPosts: GET /api/tags/{tag}/posts, encoded; cursor (opaque) omitted when null or empty", async () => {
    const page = { items: [], nextCursor: null };
    const { client, call } = makeClient(page);
    expect(await client.listTagPosts("puzzle")).toEqual(page);
    await client.listTagPosts("puzzle", { limit: 5 });
    await client.listTagPosts("puzzle", { cursor: null, limit: 5 });
    await client.listTagPosts("puzzle", { cursor: "", limit: 5 });
    await client.listTagPosts("puzzle", { cursor: "MjAyNi0xMi0yMlQxMDowMDowMC4wMDBafHAx", limit: 5 });
    await client.listTagPosts("puzzle", { cursor: "2026-12-22T10:00:00.000Z_p1" });
    await client.listTagPosts("tower defense", { limit: 5 });
    await client.listTagPosts("a/b?c#d");
    expect(call(0)).toEqual({ url: "http://api.test/api/tags/puzzle/posts", method: "GET", body: undefined });
    expect(call(1).url).toBe("http://api.test/api/tags/puzzle/posts?limit=5");
    expect(call(2).url).toBe("http://api.test/api/tags/puzzle/posts?limit=5");
    expect(call(3).url).toBe("http://api.test/api/tags/puzzle/posts?limit=5");
    expect(call(4).url).toBe("http://api.test/api/tags/puzzle/posts?cursor=MjAyNi0xMi0yMlQxMDowMDowMC4wMDBafHAx&limit=5");
    expect(call(5).url).toBe("http://api.test/api/tags/puzzle/posts?cursor=2026-12-22T10%3A00%3A00.000Z_p1");
    expect(call(6).url).toBe("http://api.test/api/tags/tower%20defense/posts?limit=5");
    expect(call(7).url).toBe("http://api.test/api/tags/a%2Fb%3Fc%23d/posts");
  });

  it("listTagPosts passes the signal", async () => {
    const { client, fetchMock } = makeClient({ items: [], nextCursor: null });
    const ctrl = new AbortController();
    await client.listTagPosts("puzzle", { limit: 5 }, ctrl.signal);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(ctrl.signal);
  });

  it("tagSuggestions: GET /api/tag-suggestions?q=, encoded, with the signal", async () => {
    const res = { items: [{ tag: "puzzle", count: 214 }] };
    const { client, call, fetchMock } = makeClient(res);
    const ctrl = new AbortController();
    expect(await client.tagSuggestions("pu", ctrl.signal)).toEqual(res);
    await client.tagSuggestions("#Pix-el_1");
    expect(call(0)).toEqual({ url: "http://api.test/api/tag-suggestions?q=pu", method: "GET", body: undefined });
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(ctrl.signal);
    expect(call(1).url).toBe("http://api.test/api/tag-suggestions?q=%23Pix-el_1");
  });
});
