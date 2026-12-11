import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";

function makeClient(body: unknown = { items: [], total: 0, page: 1, perPage: 24 }) {
  const fetchMock = vi.fn(
    async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
  const client = new ApiClient({ baseUrl: "http://api.test/", fetch: fetchMock as unknown as typeof fetch });
  const call = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i];
    return { url: String(url), method: init?.method ?? "GET" };
  };
  return { client, call };
}

describe("ApiClient F033 search", () => {
  it("getSearchCounts: GET /api/search?q=", async () => {
    const { client, call } = makeClient({ q: "dodge", games: 3, people: 1, collections: 0, tags: 2 });
    const counts = await client.getSearchCounts("dodge");
    expect(counts.games).toBe(3);
    expect(call()).toEqual({ url: "http://api.test/api/search?q=dodge", method: "GET" });
  });

  it("getSearchCounts encodes q", async () => {
    const { client, call } = makeClient({ q: "a b", games: 0, people: 0, collections: 0, tags: 0 });
    await client.getSearchCounts("#a&b");
    expect(call().url).toBe("http://api.test/api/search?q=%23a%26b");
  });

  it("searchPeople: q, page, perPage in that order", async () => {
    const { client, call } = makeClient();
    await client.searchPeople({ perPage: 24, page: 2, q: "@mia" });
    expect(call()).toEqual({ url: "http://api.test/api/search/people?q=%40mia&page=2&perPage=24", method: "GET" });
  });

  it("searchPeople only sends present keys", async () => {
    const { client, call } = makeClient();
    await client.searchPeople({ q: "mia" });
    expect(call().url).toBe("http://api.test/api/search/people?q=mia");
  });

  it("searchCollections: q, page, perPage in that order", async () => {
    const { client, call } = makeClient();
    await client.searchCollections({ perPage: 24, q: "cozy", page: 1 });
    expect(call().url).toBe("http://api.test/api/search/collections?q=cozy&page=1&perPage=24");
  });

  it("searchTags() with no args: GET /api/search/tags", async () => {
    const { client, call } = makeClient();
    await client.searchTags();
    expect(call()).toEqual({ url: "http://api.test/api/search/tags", method: "GET" });
  });

  it("searchTags: q, sort, page, perPage in that order", async () => {
    const { client, call } = makeClient();
    await client.searchTags({ perPage: 100, page: 2, sort: "name", q: "#pu" });
    expect(call().url).toBe("http://api.test/api/search/tags?q=%23pu&sort=name&page=2&perPage=100");
  });

  it("searchTags without q: sort, page, perPage", async () => {
    const { client, call } = makeClient();
    await client.searchTags({ page: 1, perPage: 100 });
    expect(call().url).toBe("http://api.test/api/search/tags?page=1&perPage=100");
  });

  it("listGames({ q, sort: relevance })", async () => {
    const { client, call } = makeClient();
    await client.listGames({ q: "dodge", sort: "relevance", page: 1, perPage: 24 });
    expect(call().url).toBe("http://api.test/api/games?q=dodge&sort=relevance&page=1&perPage=24");
  });
});
