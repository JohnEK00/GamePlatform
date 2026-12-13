import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";

function makeClient(body: unknown = { items: [], total: 0, page: 1, perPage: 6 }) {
  const fetchMock = vi.fn(
    async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
  const client = new ApiClient({ baseUrl: "http://api.test/", fetch: fetchMock as unknown as typeof fetch });
  client.setToken("tok");
  const call = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i];
    return { url: String(url), method: init?.method ?? "GET", body: init?.body ?? null };
  };
  const auth = (i = 0) => new Headers(fetchMock.mock.calls[i][1]?.headers).get("Authorization");
  return { client, call, auth };
}

describe("ApiClient F036/F045", () => {
  it("pinPost: PUT /api/posts/{id}/pin with the id encoded, no body, returns the Post", async () => {
    const { client, call, auth } = makeClient({ id: "a/b", pinned: true });
    await expect(client.pinPost("a/b")).resolves.toEqual({ id: "a/b", pinned: true });
    expect(call()).toEqual({ url: "http://api.test/api/posts/a%2Fb/pin", method: "PUT", body: null });
    expect(auth()).toBe("Bearer tok");
  });

  it("unpinPost: DELETE /api/posts/{id}/pin", async () => {
    const { client, call } = makeClient({ id: "a/b", pinned: false });
    await expect(client.unpinPost("a/b")).resolves.toEqual({ id: "a/b", pinned: false });
    expect(call()).toEqual({ url: "http://api.test/api/posts/a%2Fb/pin", method: "DELETE", body: null });
  });

  it("listTagCollections: the tag encoded, page then perPage", async () => {
    const { client, call } = makeClient();
    await client.listTagCollections("a/b", { perPage: 6, page: 2 });
    expect(call()).toEqual({ url: "http://api.test/api/tags/a%2Fb/collections?page=2&perPage=6", method: "GET", body: null });
  });

  it("listTagCollections sends only present keys and encodes spaces and +", async () => {
    const { client, call } = makeClient();
    await client.listTagCollections("tower defense");
    await client.listTagCollections("c++", { perPage: 6 });
    expect(call(0).url).toBe("http://api.test/api/tags/tower%20defense/collections");
    expect(call(1).url).toBe("http://api.test/api/tags/c%2B%2B/collections?perPage=6");
  });
});
