// F040: the reply heart and post mute methods (method, path, encoding). ASCII only.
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

describe("ApiClient F040", () => {
  it("setPostReplyHeart: PUT to heart, DELETE to un-heart, with an encoded id", async () => {
    const { client, call } = makeClient({ hearted: true, hearts: 3 });
    expect(await client.setPostReplyHeart("r1", true)).toEqual({ hearted: true, hearts: 3 });
    await client.setPostReplyHeart("a b/c", false);
    expect(call(0)).toEqual({ url: "http://api.test/api/post-replies/r1/heart", method: "PUT", body: undefined });
    expect(call(1)).toEqual({ url: "http://api.test/api/post-replies/a%20b%2Fc/heart", method: "DELETE", body: undefined });
  });

  it("mutePost / unmutePost: PUT and DELETE /api/notifications/mutes/posts/{id}, encoded", async () => {
    const { client, call } = makeClient({ muted: true, unread: 4 });
    expect(await client.mutePost("p1")).toEqual({ muted: true, unread: 4 });
    await client.unmutePost("x?y#z");
    expect(call(0)).toEqual({ url: "http://api.test/api/notifications/mutes/posts/p1", method: "PUT", body: undefined });
    expect(call(1)).toEqual({ url: "http://api.test/api/notifications/mutes/posts/x%3Fy%23z", method: "DELETE", body: undefined });
  });

  it("follow lists keep their paths and return isFollowing", async () => {
    const { client, call } = makeClient({ items: [{ id: "u2", username: "sam", displayName: "Sam", avatarUrl: null, isFollowing: true }], total: 1, page: 1, perPage: 24 });
    const r = await client.listFollowers("kai", { page: 1, perPage: 24 });
    expect(r.items[0].isFollowing).toBe(true);
    await client.listFollowing("kai");
    expect(call(0)).toMatchObject({ url: "http://api.test/api/users/kai/followers?page=1&perPage=24", method: "GET" });
    expect(call(1)).toMatchObject({ url: "http://api.test/api/users/kai/following", method: "GET" });
  });
});
