// F046: mentionSuggestions (method, path, encoding, signal, auth). ASCII only.
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";

function makeClient(body: unknown, status = 200) {
  const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
  );
  const client = new ApiClient({ baseUrl: "http://api.test", token: "tok", fetch: fetchMock as unknown as typeof fetch });
  const call = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i];
    return { url: String(url), init: init! };
  };
  return { client, call };
}

describe("ApiClient F046", () => {
  it("mentionSuggestions: GET /api/mention-suggestions?q= with the bearer token", async () => {
    const items = [{ user: { id: "u1", username: "sam", displayName: "Sam", avatarUrl: null }, following: true }];
    const { client, call } = makeClient({ items });
    expect(await client.mentionSuggestions("sa")).toEqual({ items });
    const { url, init } = call();
    expect(url).toBe("http://api.test/api/mention-suggestions?q=sa");
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("encodes q with encodeURIComponent and passes the signal", async () => {
    const { client, call } = makeClient({ items: [] });
    const ctrl = new AbortController();
    await client.mentionSuggestions("@Mi_a", ctrl.signal);
    await client.mentionSuggestions("a b&c");
    expect(call(0).url).toBe("http://api.test/api/mention-suggestions?q=%40Mi_a");
    expect(call(0).init.signal).toBe(ctrl.signal);
    expect(call(1).url).toBe("http://api.test/api/mention-suggestions?q=a%20b%26c");
  });

  it("errors carry the status (404 on servers without F046)", async () => {
    const { client } = makeClient({ error: { code: "not_found", message: "Not found" } }, 404);
    await expect(client.mentionSuggestions("sa")).rejects.toMatchObject({ status: 404 });
  });
});
