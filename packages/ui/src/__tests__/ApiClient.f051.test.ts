// F051 + F047: postImageFromScreenshot, homeFeatured, adminHomePicks, putAdminHomePicks (path, verb, body). ASCII only.
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";

function makeClient(body: unknown, status = 200) {
  const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
  );
  const client = new ApiClient({ baseUrl: "http://api.test", token: "tok", fetch: fetchMock as unknown as typeof fetch });
  const call = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i];
    return { url: String(url), method: init?.method ?? "GET", body: init?.body, headers: new Headers(init?.headers as HeadersInit) };
  };
  return { client, call, fetchMock };
}

describe("ApiClient F051", () => {
  it("postImageFromScreenshot: POST /api/post-images/from-screenshot with JSON { screenshotId } and the signal", async () => {
    const res = { id: "p1", imageUrl: "/a.png", thumbUrl: "/a_t.jpg", width: 1, height: 1, expiresAt: "x", alt: "Boss", gameId: "g1" };
    const { client, call, fetchMock } = makeClient(res, 201);
    const ctrl = new AbortController();
    expect(await client.postImageFromScreenshot("s1", ctrl.signal)).toEqual(res);
    const c = call(0);
    expect(c.url).toBe("http://api.test/api/post-images/from-screenshot");
    expect(c.method).toBe("POST");
    expect(c.body).toBe('{"screenshotId":"s1"}');
    expect(c.headers.get("Content-Type")).toBe("application/json");
    expect(c.headers.get("Authorization")).toBe("Bearer tok");
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(ctrl.signal);
  });
});

describe("ApiClient F047", () => {
  it("homeFeatured: GET /api/home/featured with the signal", async () => {
    const { client, call, fetchMock } = makeClient({ items: [] });
    const ctrl = new AbortController();
    expect(await client.homeFeatured(ctrl.signal)).toEqual({ items: [] });
    expect(call(0).url).toBe("http://api.test/api/home/featured");
    expect(call(0).method).toBe("GET");
    expect(call(0).body).toBeUndefined();
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(ctrl.signal);
  });

  it("adminHomePicks: GET /api/admin/home-picks", async () => {
    const { client, call } = makeClient({ items: [] });
    await client.adminHomePicks();
    expect(call(0)).toMatchObject({ url: "http://api.test/api/admin/home-picks", method: "GET", body: undefined });
  });

  it("putAdminHomePicks: PUT /api/admin/home-picks with JSON { gameIds } in order; [] clears", async () => {
    const { client, call } = makeClient({ items: [] });
    await client.putAdminHomePicks(["g2", "g1"]);
    await client.putAdminHomePicks([]);
    expect(call(0)).toMatchObject({ url: "http://api.test/api/admin/home-picks", method: "PUT", body: '{"gameIds":["g2","g1"]}' });
    expect(call(0).headers.get("Content-Type")).toBe("application/json");
    expect(call(1).body).toBe('{"gameIds":[]}');
  });
});
