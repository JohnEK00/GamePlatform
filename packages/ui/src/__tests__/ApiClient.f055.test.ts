// F055: savePost, unsavePost and listSavedPosts (method, path, encoding, query). ASCII only.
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
  return { client, call };
}

describe("ApiClient F055", () => {
  it("savePost: PUT /api/posts/{id}/save, encoded, no body", async () => {
    const { client, call } = makeClient({ saved: true });
    expect(await client.savePost("p1")).toEqual({ saved: true });
    await client.savePost("a b/c");
    expect(call(0)).toEqual({ url: "http://api.test/api/posts/p1/save", method: "PUT", body: undefined });
    expect(call(1).url).toBe("http://api.test/api/posts/a%20b%2Fc/save");
  });

  it("unsavePost: DELETE /api/posts/{id}/save, encoded", async () => {
    const { client, call } = makeClient({ saved: false });
    expect(await client.unsavePost("p1")).toEqual({ saved: false });
    await client.unsavePost("x?y#z");
    expect(call(0)).toEqual({ url: "http://api.test/api/posts/p1/save", method: "DELETE", body: undefined });
    expect(call(1)).toMatchObject({ url: "http://api.test/api/posts/x%3Fy%23z/save", method: "DELETE" });
  });

  it("listSavedPosts: GET /api/users/me/saved-posts; cursor omitted when null or empty", async () => {
    const page = { items: [], nextCursor: null };
    const { client, call } = makeClient(page);
    expect(await client.listSavedPosts()).toEqual(page);
    await client.listSavedPosts({ limit: 20 });
    await client.listSavedPosts({ cursor: null, limit: 20 });
    await client.listSavedPosts({ cursor: "", limit: 20 });
    await client.listSavedPosts({ cursor: "981", limit: 20 });
    await client.listSavedPosts({ cursor: "a&b=1" });
    expect(call(0)).toEqual({ url: "http://api.test/api/users/me/saved-posts", method: "GET", body: undefined });
    expect(call(1).url).toBe("http://api.test/api/users/me/saved-posts?limit=20");
    expect(call(2).url).toBe("http://api.test/api/users/me/saved-posts?limit=20");
    expect(call(3).url).toBe("http://api.test/api/users/me/saved-posts?limit=20");
    expect(call(4).url).toBe("http://api.test/api/users/me/saved-posts?cursor=981&limit=20");
    expect(call(5).url).toBe("http://api.test/api/users/me/saved-posts?cursor=a%26b%3D1");
  });
});
