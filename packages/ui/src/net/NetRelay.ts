// F060: the parent side of online multiplayer (docs/features/F060-online-multiplayer.md). The sandboxed game never opens a
// socket: it posts `webgame:net-send` to the player, which validates the message and relays it over a WebSocket that it
// authenticates with a single-use ticket. Every server message goes back to the game unchanged as `webgame:net-recv`.
// Pure TypeScript (no React), so it is unit-testable with a fake WebSocket.

export type NetStatus = "idle" | "connecting" | "online" | "offline" | "unavailable";

/** Why the parent reports `unavailable` without ever opening a socket. */
export type NetUnavailableReason = "signin" | "unsupported" | "studio";

export type NetPeer = { peer: number; name: string };

/** The parent's own view of the current room (for the toolbar chip). */
export type NetRoomView = {
  code: string;
  public: boolean;
  locked: boolean;
  maxPlayers: number;
  host: number;
  you: number;
  /** In peer id order, you included. */
  peers: NetPeer[];
};

/** A serialised game message (`webgame:net-send` → `msg`) may be at most this many UTF-8 bytes. */
export const NET_SEND_MAX_BYTES = 6 * 1024;
/** Messages the game sends while the socket is connecting are queued up to this count; extras are dropped. */
export const NET_QUEUE_MAX = 16;

/** Room codes: 6 characters from this alphabet (no I, O, 0, 1). */
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;

/** Uppercases and trims `raw`; returns the code when it is 6 valid characters, else null. */
export function normalizeRoomCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.trim().toUpperCase();
  return ROOM_CODE_RE.test(code) ? code : null;
}

/** `webgame:net-recv` envelope (parent → game). */
export function netRecv(msg: unknown): { type: "webgame:net-recv"; msg: unknown } {
  return { type: "webgame:net-recv", msg };
}

/** The parent-local `status` message. */
export function netStatusMsg(status: NetStatus, reason?: string | null): { t: "status"; status: NetStatus; reason?: string } {
  return reason ? { t: "status", status, reason } : { t: "status", status };
}

/** A validated game → parent message: one wire client message, or the parent-local connect / disconnect. */
export type NetClientMessage =
  | { t: "create"; public?: boolean; req?: string }
  | { t: "join"; code: string; req?: string }
  | { t: "quick"; req?: string }
  | { t: "leave" }
  | { t: "send"; d: unknown; to?: number }
  | { t: "lock"; locked: boolean }
  | { t: "kick"; peer: number }
  | { t: "ping"; n: number }
  | { t: "connect" }
  | { t: "disconnect" };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

const isReq = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 64;
const isPeerId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;

function utf8Length(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * Validates a game message strictly: `t` from the client table (or connect / disconnect), the right field types, and
 * at most {@link NET_SEND_MAX_BYTES} serialised. Returns a clean copy with only the known fields, or null (drop it).
 */
export function parseNetClientMessage(raw: unknown): NetClientMessage | null {
  if (!isPlainObject(raw) || typeof raw.t !== "string") return null;
  let json: string | undefined;
  try {
    json = JSON.stringify(raw);
  } catch {
    return null; // cycles, BigInt, ...
  }
  if (typeof json !== "string" || utf8Length(json) > NET_SEND_MAX_BYTES) return null;
  const optReq = (): { ok: boolean; req?: string } => (raw.req === undefined ? { ok: true } : isReq(raw.req) ? { ok: true, req: raw.req } : { ok: false });
  switch (raw.t) {
    case "connect":
    case "disconnect":
    case "leave":
      return { t: raw.t };
    case "create": {
      const r = optReq();
      if (!r.ok || (raw.public !== undefined && typeof raw.public !== "boolean")) return null;
      const m: NetClientMessage = { t: "create" };
      if (raw.public !== undefined) m.public = raw.public as boolean;
      if (r.req !== undefined) m.req = r.req;
      return m;
    }
    case "join": {
      const r = optReq();
      if (!r.ok || typeof raw.code !== "string" || raw.code.length < 1 || raw.code.length > 64) return null;
      const m: NetClientMessage = { t: "join", code: raw.code };
      if (r.req !== undefined) m.req = r.req;
      return m;
    }
    case "quick": {
      const r = optReq();
      if (!r.ok) return null;
      return r.req !== undefined ? { t: "quick", req: r.req } : { t: "quick" };
    }
    case "send": {
      if (!("d" in raw) || raw.d === undefined) return null;
      if (raw.to !== undefined && !isPeerId(raw.to)) return null;
      // `d` must survive JSON (functions / symbols at the top level vanish).
      if (typeof raw.d === "function" || typeof raw.d === "symbol") return null;
      // Re-parse so the relayed payload is exactly what JSON can carry.
      const d: unknown = JSON.parse(json).d;
      return raw.to !== undefined ? { t: "send", d, to: raw.to as number } : { t: "send", d };
    }
    case "lock":
      return typeof raw.locked === "boolean" ? { t: "lock", locked: raw.locked } : null;
    case "kick":
      return isPeerId(raw.peer) ? { t: "kick", peer: raw.peer } : null;
    case "ping":
      return typeof raw.n === "number" && Number.isFinite(raw.n) ? { t: "ping", n: raw.n } : null;
    default:
      return null;
  }
}

/** The subset of the WebSocket API the relay uses (so tests can inject a fake). */
export interface NetSocket {
  readyState: number;
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}
export type NetSocketConstructor = new (url: string) => NetSocket;

const WS_OPEN = 1;

export type NetRelayOptions = {
  /** Without it the relay never opens a socket and answers every net-send with this status. */
  unavailable?: NetUnavailableReason | null;
  /** Fetches a single-use ticket (POST /api/games/{id}/net/ticket). */
  getTicket?: () => Promise<{ ticket: string }>;
  /** Builds the socket URL for a ticket. */
  socketUrl?: (ticket: string) => string;
  /** Delivers a `net-recv` payload to the game (the caller wraps it with {@link netRecv}). */
  deliver: (msg: unknown) => void;
  /** Called whenever the room view changes (null = not in a room). */
  onRoom?: (room: NetRoomView | null) => void;
  /** Called on every status change. */
  onStatus?: (status: NetStatus, reason: string | null) => void;
  /** Injected for tests; defaults to the global WebSocket. */
  WebSocketImpl?: NetSocketConstructor;
};

/**
 * One relay per running game instance. Create it when the game frame (re)loads, call {@link announce} on
 * `webgame:ready`, pass every `webgame:net-send` `msg` to {@link handleGameMessage}, and {@link dispose} on unmount
 * or reload.
 */
export class NetRelay {
  status: NetStatus;
  reason: string | null;
  room: NetRoomView | null = null;

  private readonly opts: NetRelayOptions;
  private socket: NetSocket | null = null;
  private queue: NetClientMessage[] = [];
  /** Bumped on every new connection attempt / close, so late ticket answers and socket events are ignored. */
  private gen = 0;
  private lastServerError: string | null = null;
  private disposed = false;

  constructor(opts: NetRelayOptions) {
    this.opts = opts;
    this.status = opts.unavailable ? "unavailable" : "idle";
    this.reason = opts.unavailable ?? null;
  }

  /** Sends the current status (after `webgame:ready`), then the invite code when there is one. */
  announce(invite?: string | null): void {
    if (this.disposed) return;
    this.deliver(netStatusMsg(this.status, this.reason));
    const code = normalizeRoomCode(invite);
    if (code) this.deliver({ t: "invite", code });
  }

  /** A `webgame:net-send` `msg` from the (verified) game frame. Invalid messages are dropped silently. */
  handleGameMessage(raw: unknown): void {
    if (this.disposed) return;
    const msg = parseNetClientMessage(raw);
    if (!msg) return;
    if (this.opts.unavailable) {
      this.deliver(netStatusMsg("unavailable", this.opts.unavailable));
      return;
    }
    if (msg.t === "disconnect") {
      this.disconnect();
      return;
    }
    if (this.status === "idle" || this.status === "offline") this.connect();
    if (msg.t === "connect") return;
    if (this.status === "online" && this.socket && this.socket.readyState === WS_OPEN) this.write(msg);
    else if (this.status === "connecting" && this.queue.length < NET_QUEUE_MAX) this.queue.push(msg);
  }

  /**
   * The relay is being replaced while the same game keeps running (e.g. the viewer signed out): an open or opening
   * connection is reported to the game like a lost socket (`offline`/`disconnected`, then `left` when in a room), then
   * the relay is disposed.
   */
  shutdown(): void {
    if (this.disposed) return;
    if (this.status === "connecting" || this.status === "online") {
      this.gen++;
      this.queue = [];
      this.closeSocket();
      const inRoom = this.room !== null;
      this.setRoom(null);
      this.setStatus("offline", "disconnected");
      if (inRoom) this.deliver({ t: "left", reason: "disconnected" });
    }
    this.dispose();
  }

  /** Closes the socket without telling the game (unmount / reload). */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.gen++;
    this.queue = [];
    this.closeSocket();
    this.room = null;
  }

  private deliver(msg: unknown): void {
    if (!this.disposed) this.opts.deliver(msg);
  }

  private setStatus(status: NetStatus, reason: string | null = null): void {
    this.status = status;
    this.reason = reason;
    this.deliver(netStatusMsg(status, reason));
    this.opts.onStatus?.(status, reason);
  }

  private setRoom(room: NetRoomView | null): void {
    this.room = room;
    this.opts.onRoom?.(room);
  }

  private connect(): void {
    const gen = ++this.gen;
    this.queue = [];
    this.lastServerError = null;
    this.setStatus("connecting");
    const fail = () => {
      if (gen !== this.gen || this.disposed) return;
      this.gen++;
      this.queue = [];
      this.closeSocket();
      this.setStatus("offline", "failed");
    };
    const { getTicket, socketUrl } = this.opts;
    const Impl = this.opts.WebSocketImpl ?? (typeof WebSocket !== "undefined" ? (WebSocket as unknown as NetSocketConstructor) : undefined);
    if (!getTicket || !socketUrl || !Impl) {
      fail();
      return;
    }
    let p: Promise<{ ticket: string }>;
    try {
      p = getTicket();
    } catch {
      fail();
      return;
    }
    p.then(
      (r) => {
        if (gen !== this.gen || this.disposed) return;
        if (!r || typeof r.ticket !== "string" || !r.ticket) return fail();
        let ws: NetSocket;
        try {
          ws = new Impl(socketUrl(r.ticket));
        } catch {
          return fail();
        }
        this.socket = ws;
        let opened = false;
        ws.onopen = () => {
          if (gen !== this.gen || this.disposed) return;
          opened = true;
          this.setStatus("online");
          const q = this.queue;
          this.queue = [];
          for (const m of q) this.write(m);
        };
        ws.onmessage = (ev) => {
          if (gen !== this.gen || this.disposed) return;
          this.onServerFrame(ev.data);
        };
        ws.onerror = () => {
          /* the close event follows */
        };
        ws.onclose = () => {
          if (gen !== this.gen || this.disposed) return;
          if (!opened) return fail();
          this.gen++;
          this.socket = null;
          this.queue = [];
          const inRoom = this.room !== null;
          const reason = this.lastServerError ?? "disconnected";
          this.setRoom(null);
          this.setStatus("offline", reason);
          if (inRoom) this.deliver({ t: "left", reason: "disconnected" });
        };
      },
      () => fail(),
    );
  }

  private disconnect(): void {
    this.gen++;
    this.queue = [];
    this.closeSocket();
    const inRoom = this.room !== null;
    if (inRoom) this.setRoom(null);
    this.setStatus("idle");
    if (inRoom) this.deliver({ t: "left", reason: "disconnected" });
  }

  private closeSocket(): void {
    const ws = this.socket;
    this.socket = null;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try {
      ws.close(1000);
    } catch {
      /* already closed */
    }
  }

  private write(msg: NetClientMessage): void {
    try {
      this.socket?.send(JSON.stringify(msg));
    } catch {
      /* the close event reports it */
    }
  }

  private onServerFrame(data: unknown): void {
    if (typeof data !== "string") return;
    let msg: unknown;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (!isPlainObject(msg) || typeof msg.t !== "string") return;
    this.lastServerError = msg.t === "error" && typeof msg.code === "string" ? msg.code : null;
    this.trackRoom(msg);
    // Unchanged, as received.
    this.deliver(msg);
  }

  private trackRoom(msg: Record<string, unknown>): void {
    const room = this.room;
    switch (msg.t) {
      case "joined": {
        const r = msg.room;
        if (!isPlainObject(r) || typeof r.code !== "string") return;
        const peers = Array.isArray(r.peers) ? r.peers.filter((p): p is NetPeer => isPlainObject(p) && isPeerId(p.peer) && typeof p.name === "string") : [];
        this.setRoom({
          code: r.code,
          public: r.public === true,
          locked: r.locked === true,
          maxPlayers: typeof r.maxPlayers === "number" ? r.maxPlayers : 0,
          host: isPeerId(r.host) ? r.host : 0,
          you: isPeerId(r.you) ? r.you : 0,
          peers: peers.map((p) => ({ peer: p.peer, name: p.name })).sort((a, b) => a.peer - b.peer),
        });
        return;
      }
      case "peer-join": {
        const p = msg.peer;
        if (!room || !isPlainObject(p) || !isPeerId(p.peer) || typeof p.name !== "string") return;
        const peers = room.peers.filter((x) => x.peer !== p.peer).concat({ peer: p.peer, name: p.name });
        this.setRoom({ ...room, peers: peers.sort((a, b) => a.peer - b.peer) });
        return;
      }
      case "peer-leave": {
        if (!room || !isPeerId(msg.peer)) return;
        this.setRoom({ ...room, peers: room.peers.filter((x) => x.peer !== msg.peer) });
        return;
      }
      case "host": {
        if (!room || !isPeerId(msg.peer)) return;
        this.setRoom({ ...room, host: msg.peer });
        return;
      }
      case "locked": {
        if (!room || typeof msg.locked !== "boolean") return;
        this.setRoom({ ...room, locked: msg.locked });
        return;
      }
      case "left": {
        if (room) this.setRoom(null);
        return;
      }
      default:
        return;
    }
  }
}
