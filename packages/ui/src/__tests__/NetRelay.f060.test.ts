// F060: NetRelay validation and room view, without React. ASCII-only.
import { describe, expect, it } from "vitest";
import { NET_SEND_MAX_BYTES, NetRelay, normalizeRoomCode, parseNetClientMessage, type NetRoomView, type NetSocket } from "../net/NetRelay";

describe("parseNetClientMessage (F060)", () => {
  it("accepts every client t with the right types and keeps only the known fields", () => {
    expect(parseNetClientMessage({ t: "create" })).toEqual({ t: "create" });
    expect(parseNetClientMessage({ t: "create", public: false, req: "r", x: 1 })).toEqual({ t: "create", public: false, req: "r" });
    expect(parseNetClientMessage({ t: "join", code: "abc234" })).toEqual({ t: "join", code: "abc234" });
    expect(parseNetClientMessage({ t: "quick", req: "q".repeat(64) })).toEqual({ t: "quick", req: "q".repeat(64) });
    expect(parseNetClientMessage({ t: "leave", junk: true })).toEqual({ t: "leave" });
    expect(parseNetClientMessage({ t: "send", d: null })).toEqual({ t: "send", d: null });
    expect(parseNetClientMessage({ t: "send", d: [1, "a"], to: 4 })).toEqual({ t: "send", d: [1, "a"], to: 4 });
    expect(parseNetClientMessage({ t: "lock", locked: false })).toEqual({ t: "lock", locked: false });
    expect(parseNetClientMessage({ t: "kick", peer: 2 })).toEqual({ t: "kick", peer: 2 });
    expect(parseNetClientMessage({ t: "ping", n: 0 })).toEqual({ t: "ping", n: 0 });
    expect(parseNetClientMessage({ t: "connect" })).toEqual({ t: "connect" });
    expect(parseNetClientMessage({ t: "disconnect" })).toEqual({ t: "disconnect" });
  });

  it("rejects unknown t, bad types, unserialisable and oversized messages", () => {
    const cyclic: Record<string, unknown> = { t: "send" };
    cyclic.d = cyclic;
    for (const m of [
      undefined,
      { t: "pong", n: 1 },
      { t: "send", d: undefined },
      { t: "send", d: () => 1 },
      { t: "send", d: 1n },
      cyclic,
      { t: "join", code: "" },
      { t: "join", code: "x".repeat(65) },
      { t: "quick", req: 5 },
      { t: "kick", peer: 2.5 },
      { t: "ping", n: Infinity },
      new Date(),
    ])
      expect(parseNetClientMessage(m)).toBeNull();
    // The 6 KiB cap counts UTF-8 bytes of the whole message.
    const room = NET_SEND_MAX_BYTES - JSON.stringify({ t: "send", d: "" }).length;
    expect(parseNetClientMessage({ t: "send", d: "a".repeat(room) })).not.toBeNull();
    expect(parseNetClientMessage({ t: "send", d: "a".repeat(room + 1) })).toBeNull();
    expect(parseNetClientMessage({ t: "send", d: "\u00e9".repeat(Math.ceil(room / 2) + 1) })).toBeNull();
  });

  it("normalizeRoomCode", () => {
    expect(normalizeRoomCode(" abc234 ")).toBe("ABC234");
    expect(normalizeRoomCode("ABCDE0")).toBeNull();
    expect(normalizeRoomCode("ABCDEI")).toBeNull();
    expect(normalizeRoomCode(null)).toBeNull();
  });
});

describe("NetRelay room view (F060)", () => {
  it("tracks joined, peer-join, peer-leave, host, locked and left", async () => {
    let sock: (NetSocket & { emit(m: unknown): void }) | null = null;
    class S implements NetSocket {
      readyState = 0;
      onopen: NetSocket["onopen"] = null;
      onmessage: NetSocket["onmessage"] = null;
      onclose: NetSocket["onclose"] = null;
      onerror: NetSocket["onerror"] = null;
      constructor() {
        sock = Object.assign(this, { emit: (m: unknown) => this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(m) })) });
      }
      send() {}
      close() {}
    }
    const rooms: (NetRoomView | null)[] = [];
    const delivered: unknown[] = [];
    const r = new NetRelay({ getTicket: async () => ({ ticket: "t" }), socketUrl: (t) => `ws://x/${t}`, deliver: (m) => delivered.push(m), onRoom: (v) => rooms.push(v), WebSocketImpl: S });
    r.handleGameMessage({ t: "connect" });
    await Promise.resolve();
    await Promise.resolve();
    const s = sock!;
    s.readyState = 1;
    s.onopen?.(new Event("open"));
    s.emit({ t: "joined", room: { code: "ABC234", public: true, locked: false, maxPlayers: 3, host: 1, you: 2, peers: [{ peer: 2, name: "Me" }, { peer: 1, name: "H" }] } });
    expect(r.room).toEqual({ code: "ABC234", public: true, locked: false, maxPlayers: 3, host: 1, you: 2, peers: [{ peer: 1, name: "H" }, { peer: 2, name: "Me" }] });
    s.emit({ t: "peer-join", peer: { peer: 3, name: "C" } });
    s.emit({ t: "peer-leave", peer: 1, reason: "disconnected" });
    s.emit({ t: "host", peer: 2 });
    s.emit({ t: "locked", locked: true });
    expect(r.room).toMatchObject({ host: 2, locked: true, peers: [{ peer: 2, name: "Me" }, { peer: 3, name: "C" }] });
    s.emit({ t: "left", reason: "kicked" });
    expect(r.room).toBeNull();
    expect(rooms.at(-1)).toBeNull();
    expect(rooms).toHaveLength(6);
  });

  it("dispose closes without delivering anything", async () => {
    let closed = 0;
    class S implements NetSocket {
      readyState = 0;
      onopen: NetSocket["onopen"] = null;
      onmessage: NetSocket["onmessage"] = null;
      onclose: NetSocket["onclose"] = null;
      onerror: NetSocket["onerror"] = null;
      send() {}
      close() {
        closed++;
      }
    }
    const delivered: unknown[] = [];
    const r = new NetRelay({ getTicket: async () => ({ ticket: "t" }), socketUrl: () => "ws://x", deliver: (m) => delivered.push(m), WebSocketImpl: S });
    r.handleGameMessage({ t: "connect" });
    await Promise.resolve();
    await Promise.resolve();
    const n = delivered.length;
    r.dispose();
    expect(closed).toBe(1);
    r.handleGameMessage({ t: "quick" });
    expect(delivered.length).toBe(n);
  });

  it("shutdown (same game, relay replaced) reports offline/disconnected and left, then closes", async () => {
    let sock: NetSocket | null = null;
    class S implements NetSocket {
      readyState = 0;
      onopen: NetSocket["onopen"] = null;
      onmessage: NetSocket["onmessage"] = null;
      onclose: NetSocket["onclose"] = null;
      onerror: NetSocket["onerror"] = null;
      closed = false;
      constructor() {
        sock = this;
      }
      send() {}
      close() {
        this.closed = true;
      }
    }
    const delivered: unknown[] = [];
    const r = new NetRelay({ getTicket: async () => ({ ticket: "t" }), socketUrl: () => "ws://x", deliver: (m) => delivered.push(m), WebSocketImpl: S });
    r.handleGameMessage({ t: "quick" });
    await Promise.resolve();
    await Promise.resolve();
    const s = sock! as S;
    s.readyState = 1;
    s.onopen?.(new Event("open"));
    s.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ t: "joined", room: { code: "ABC234", public: true, locked: false, maxPlayers: 2, host: 1, you: 1, peers: [{ peer: 1, name: "A" }] } }) }));
    r.shutdown();
    expect(delivered.slice(-2)).toEqual([
      { t: "status", status: "offline", reason: "disconnected" },
      { t: "left", reason: "disconnected" },
    ]);
    expect(s.closed).toBe(true);
  });
});
