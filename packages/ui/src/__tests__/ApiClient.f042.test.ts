// F042: the four block methods (method, path, encoding). ASCII only.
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

describe("ApiClient F042", () => {
  it("blockUser / unblockUser: PUT and DELETE with an encoded username", async () => {
    const { client, call } = makeClient({ blocked: true });
    expect(await client.blockUser("sam")).toEqual({ blocked: true });
    await client.unblockUser("a b/c");
    expect(call(0)).toEqual({ url: "http://api.test/api/users/sam/block", method: "PUT", body: undefined });
    expect(call(1)).toEqual({ url: "http://api.test/api/users/a%20b%2Fc/block", method: "DELETE", body: undefined });
  });

  it("listBlockedUsers sends page and perPage; listBlockedIds", async () => {
    const { client, call } = makeClient({ items: [], total: 0, page: 2, perPage: 20 });
    await client.listBlockedUsers({ page: 2, perPage: 20 });
    await client.listBlockedUsers();
    await client.listBlockedIds();
    expect(call(0)).toMatchObject({ url: "http://api.test/api/users/me/blocks?page=2&perPage=20", method: "GET" });
    expect(call(1)).toMatchObject({ url: "http://api.test/api/users/me/blocks", method: "GET" });
    expect(call(2)).toMatchObject({ url: "http://api.test/api/users/me/blocks/ids", method: "GET" });
  });
});
