import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";

function makeClient(body: unknown = { items: [], total: 0, page: 1, perPage: 24 }, status = 200) {
  const fetchMock = vi.fn(
    async (_url: RequestInfo | URL, _init?: RequestInit) =>
      status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
  );
  const client = new ApiClient({ baseUrl: "http://api.test/", fetch: fetchMock as unknown as typeof fetch });
  client.setToken("tok");
  const call = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i];
    return { url: String(url), method: init?.method ?? "GET" };
  };
  const auth = (i = 0) => new Headers(fetchMock.mock.calls[i][1]?.headers).get("Authorization");
  return { client, call, auth, fetchMock };
}

describe("ApiClient F043 play history", () => {
  it("listPlayHistory: page then perPage", async () => {
    const { client, call, auth } = makeClient();
    await client.listPlayHistory({ perPage: 4, page: 1 });
    expect(call()).toEqual({ url: "http://api.test/api/users/me/history?page=1&perPage=4", method: "GET" });
    expect(auth()).toBe("Bearer tok");
  });

  it("listPlayHistory sends only present keys", async () => {
    const { client, call } = makeClient();
    await client.listPlayHistory();
    await client.listPlayHistory({ perPage: 24 });
    expect(call(0).url).toBe("http://api.test/api/users/me/history");
    expect(call(1).url).toBe("http://api.test/api/users/me/history?perPage=24");
  });

  it("removeFromPlayHistory: DELETE with the id encoded", async () => {
    const { client, call } = makeClient(null, 204);
    await expect(client.removeFromPlayHistory("a/b")).resolves.toBeUndefined();
    expect(call()).toEqual({ url: "http://api.test/api/users/me/history/a%2Fb", method: "DELETE" });
  });

  it("clearPlayHistory: DELETE /api/users/me/history", async () => {
    const { client, call } = makeClient(null, 204);
    await client.clearPlayHistory();
    expect(call()).toEqual({ url: "http://api.test/api/users/me/history", method: "DELETE" });
  });
});

describe("ApiClient F044 posts about a game or collection", () => {
  it("listGamePosts: page then perPage", async () => {
    const { client, call } = makeClient();
    await client.listGamePosts("g1", { perPage: 5, page: 2 });
    expect(call()).toEqual({ url: "http://api.test/api/games/g1/posts?page=2&perPage=5", method: "GET" });
  });

  it("listGamePosts encodes the id and omits absent keys", async () => {
    const { client, call } = makeClient();
    await client.listGamePosts("a b");
    expect(call().url).toBe("http://api.test/api/games/a%20b/posts");
  });

  it("listCollectionPosts: page then perPage", async () => {
    const { client, call } = makeClient();
    await client.listCollectionPosts("c/1", { page: 1, perPage: 5 });
    expect(call()).toEqual({ url: "http://api.test/api/collections/c%2F1/posts?page=1&perPage=5", method: "GET" });
  });
});
