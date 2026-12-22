// F060: createNetTicket and the relay socket URL. ASCII-only.
import { describe, expect, it, vi } from "vitest";
import { ApiClient, toWebSocketUrl } from "../api/client";

describe("ApiClient F060", () => {
  it("createNetTicket: POST /api/games/{id}/net/ticket with the bearer token", async () => {
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ ticket: "t".repeat(32), expiresAt: "2026-12-22T00:00:30Z" }), { status: 200 }),
    );
    const client = new ApiClient({ baseUrl: "http://api.test", token: "tok", fetch: fetchMock as unknown as typeof fetch });
    expect(await client.createNetTicket("a b")).toEqual({ ticket: "t".repeat(32), expiresAt: "2026-12-22T00:00:30Z" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("http://api.test/api/games/a%20b/net/ticket");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("createNetTicket: 409 without multiplayer surfaces as an ApiError conflict", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { code: "conflict", message: "multiplayer not enabled" } }), { status: 409 }));
    const client = new ApiClient({ baseUrl: "", token: "tok", fetch: fetchMock as unknown as typeof fetch });
    await expect(client.createNetTicket("g1")).rejects.toMatchObject({ code: "conflict", status: 409, message: "multiplayer not enabled" });
  });

  it("netSocketUrl maps http to ws and https to wss, and encodes the ticket", () => {
    expect(new ApiClient({ baseUrl: "http://localhost:8080/" }).netSocketUrl("g1", "a+b/c")).toBe("ws://localhost:8080/api/games/g1/net?ticket=a%2Bb%2Fc");
    expect(new ApiClient({ baseUrl: "https://games.example" }).netSocketUrl("g 1", "t")).toBe("wss://games.example/api/games/g%201/net?ticket=t");
  });

  it("toWebSocketUrl derives a relative base from the page origin", () => {
    expect(toWebSocketUrl("", "/api/x", "http://localhost:5173")).toBe("ws://localhost:5173/api/x");
    expect(toWebSocketUrl("", "/api/x", "https://games.example")).toBe("wss://games.example/api/x");
    expect(toWebSocketUrl("/sub/", "/api/x", "https://games.example")).toBe("wss://games.example/sub/api/x");
    expect(toWebSocketUrl("//cdn.example", "/api/x", "https://games.example")).toBe("wss://cdn.example/api/x");
    // Default: window.location (jsdom: http://localhost:3000 or similar).
    expect(toWebSocketUrl("", "/api/x")).toBe(`${window.location.origin.replace(/^http/, "ws")}/api/x`);
  });
});
