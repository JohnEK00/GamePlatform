// F053: editPost and editPostReply (method, path, encoding, body). ASCII only.
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";

function makeClient(body: unknown) {
  const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
  const client = new ApiClient({ baseUrl: "http://api.test", token: "tok", fetch: fetchMock as unknown as typeof fetch });
  const call = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i];
    return { url: String(url), method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body };
  };
  return { client, call };
}

describe("ApiClient F053", () => {
  it("editPost: PATCH /api/posts/{id}, encoded, with the JSON body", async () => {
    const saved = { id: "p1", body: "Hello world", editedAt: "2026-12-18T15:04:00.000Z", canEdit: true };
    const { client, call } = makeClient(saved);
    expect(await client.editPost("p1", { body: "Hello world", baseEditedAt: null })).toEqual(saved);
    await client.editPost("a b/c", { body: "", images: [{ id: "i1", alt: "A red fox" }], baseEditedAt: "2026-12-18T15:00:00.000Z" });
    expect(call(0)).toEqual({ url: "http://api.test/api/posts/p1", method: "PATCH", body: { body: "Hello world", baseEditedAt: null } });
    expect(call(1)).toEqual({
      url: "http://api.test/api/posts/a%20b%2Fc",
      method: "PATCH",
      body: { body: "", images: [{ id: "i1", alt: "A red fox" }], baseEditedAt: "2026-12-18T15:00:00.000Z" },
    });
  });

  it("editPostReply: PATCH /api/post-replies/{id}, encoded, with the JSON body", async () => {
    const { client, call } = makeClient({ id: "r1", body: "Fixed" });
    expect(await client.editPostReply("r1", { body: "Fixed", baseEditedAt: null })).toEqual({ id: "r1", body: "Fixed" });
    await client.editPostReply("x?y#z", { body: "Again", baseEditedAt: "2026-12-18T15:00:00.000Z" });
    expect(call(0)).toEqual({ url: "http://api.test/api/post-replies/r1", method: "PATCH", body: { body: "Fixed", baseEditedAt: null } });
    expect(call(1)).toEqual({
      url: "http://api.test/api/post-replies/x%3Fy%23z",
      method: "PATCH",
      body: { body: "Again", baseEditedAt: "2026-12-18T15:00:00.000Z" },
    });
  });
});
