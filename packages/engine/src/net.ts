/**
 * F060 online multiplayer: `engine.net` and the `NetInterpolator` helper.
 * Contract: docs/features/F060-online-multiplayer.md. The parent page owns the WebSocket; the game only
 * exchanges `webgame:net-send` / `webgame:net-recv` messages with it.
 */
import { defaultHasParent, defaultPoster, type Poster } from './platform';

export type NetStatus = 'idle' | 'connecting' | 'online' | 'offline' | 'unavailable';
export interface NetPlayer { peer: number; name: string; isMe: boolean; isHost: boolean }
export interface NetRoom { code: string; public: boolean; locked: boolean; maxPlayers: number; players: NetPlayer[] }

/** Event name → callback signature for `engine.net.on`. */
export interface NetEvents {
  message: (from: number, data: unknown) => void;
  join: (player: NetPlayer) => void;
  leave: (player: NetPlayer, reason: string) => void;
  host: (peer: number) => void;
  room: (room: NetRoom | null) => void;
  status: (status: NetStatus, reason: string | null) => void;
  left: (reason: string) => void;
  error: (code: string) => void;
  invite: (code: string) => void;
}
export type NetEvent = keyof NetEvents;

/** Game → parent net messages (wire client messages plus the parent-local connect/disconnect). */
export type NetClientMessage =
  | { t: 'connect' }
  | { t: 'disconnect' }
  | { t: 'create'; public?: boolean; req?: string }
  | { t: 'join'; code: string; req?: string }
  | { t: 'quick'; req?: string }
  | { t: 'leave' }
  | { t: 'send'; d: unknown; to?: number }
  | { t: 'lock'; locked: boolean }
  | { t: 'kick'; peer: number }
  | { t: 'ping'; n: number };

/** Room code alphabet and length (no I, O, 0, 1). */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
/** Room op (`createRoom` / `joinRoom` / `quickMatch`) timeout. */
export const NET_OP_TIMEOUT_MS = 10_000;
/** Ping interval while online. */
export const NET_PING_INTERVAL_MS = 2000;
/** RTT exponential moving average weight. */
export const NET_RTT_ALPHA = 0.25;
/** Largest `send` payload, serialised as JSON, in UTF-8 bytes. */
export const NET_MAX_PAYLOAD_BYTES = 4096;
/** Incoming queue cap (frames stop while the tab is hidden); relayed `msg`/`pong` are dropped first. */
export const NET_MAX_QUEUE = 4096;

const STATUSES: readonly string[] = ['idle', 'connecting', 'online', 'offline', 'unavailable'];
const NAME_STRIP_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Uppercase + trim a room code; null unless it is 6 characters of the code alphabet. */
export function normalizeRoomCode(code: unknown): string | null {
  if (typeof code !== 'string') return null;
  const c = code.trim().toUpperCase();
  return ROOM_CODE_RE.test(c) ? c : null;
}

/** UTF-8 byte length of a string. */
export function utf8Length(s: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/** Serialised size of a payload in bytes, or null if it isn't JSON-serialisable. */
export function payloadSize(data: unknown): number | null {
  let s: string | undefined;
  try {
    s = JSON.stringify(data);
  } catch {
    return null;
  }
  return typeof s === 'string' ? utf8Length(s) : null;
}

const isPeerId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;
const cleanName = (v: unknown, peer: number): string => {
  const s = typeof v === 'string' ? Array.from(v.replace(NAME_STRIP_RE, '').trim()).slice(0, 32).join('').trim() : '';
  return s || `Player ${peer}`;
};

interface PendingOp {
  req: string;
  resolve(room: NetRoom | null): void;
  timer: ReturnType<typeof setTimeout>;
}

interface Queued {
  msg: Record<string, unknown>;
  /** Arrival time (ms, `now()` clock). */
  at: number;
}

export interface NetOptions {
  /** How to post to the parent (default: `window.parent.postMessage`). */
  post?: Poster;
  /** Whether a parent window exists (default: frame check). Standalone → status `unavailable`. */
  hasParent?: () => boolean;
  /** Clock in ms for RTT (default `performance.now`). */
  now?: () => number;
}

interface RoomState {
  code: string;
  public: boolean;
  locked: boolean;
  maxPlayers: number;
  host: number;
  me: number;
  peers: { peer: number; name: string }[];
}

/**
 * `engine.net`: rooms, peers and relayed messages through the parent page. Incoming messages are queued and
 * dispatched by the engine at the start of the next frame, before the first fixed `update` step, so state
 * fields and event handlers only change between updates.
 */
export class Net {
  /** Connection status (from the parent). `unavailable` immediately when standalone. */
  status: NetStatus = 'idle';
  /** Why the status is what it is (`signin`, `unsupported`, `studio`, `standalone`, `failed`, `disconnected`, a server error code). */
  reason: string | null = null;
  /** Code from an invite link (set once; the game decides whether to join). */
  invite: string | null = null;
  /** Smoothed round-trip time in ms, from pings every 2 s while online. */
  rtt: number | null = null;
  /** Last error code (`busy`, `invalid`, `timeout`, `unavailable`, `cancelled`, a server error code ...). */
  lastError: string | null = null;

  private readonly post: Poster;
  private readonly hasParentFn: () => boolean;
  private readonly now: () => number;
  private readonly standalone: boolean;
  private state: RoomState | null = null;
  private roomView: NetRoom | null = null;
  private pending: PendingOp | null = null;
  /** Reqs of ops that already resolved null (timeout / offline / cancelled): a late `joined` is left at once. */
  private readonly stale = new Set<string>();
  private queue: Queued[] = [];
  private readonly handlers = new Map<NetEvent, Set<(...args: never[]) => void>>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pingSeq = 0;
  private readonly pings = new Map<number, number>();
  private seq = 0;
  private destroyed = false;

  constructor(opts: NetOptions = {}) {
    this.post = opts.post ?? defaultPoster();
    this.hasParentFn = opts.hasParent ?? defaultHasParent;
    this.now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.standalone = !this.hasParentFn();
    if (this.standalone) {
      this.status = 'unavailable';
      this.reason = 'standalone';
    }
  }

  // ---------------------------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------------------------

  /** `status !== 'unavailable'`. */
  get available(): boolean {
    return this.status !== 'unavailable';
  }
  /** The current room, or null. A new object after every change. */
  get room(): NetRoom | null {
    return this.roomView;
  }
  /** My peer id in the room. */
  get me(): number | null {
    return this.state?.me ?? null;
  }
  /** The host's peer id. */
  get host(): number | null {
    return this.state?.host ?? null;
  }
  /** Whether I am the room's host. */
  get isHost(): boolean {
    return !!this.state && this.state.host === this.state.me;
  }
  /** Players in id order (`[]` when not in a room). */
  get players(): NetPlayer[] {
    return this.roomView?.players ?? [];
  }
  /** Number of incoming messages waiting for the next dispatch. */
  get queued(): number {
    return this.queue.length;
  }

  // ---------------------------------------------------------------------------------------------
  // Calls
  // ---------------------------------------------------------------------------------------------

  /** Open the parent's socket (no-op when unavailable). Room ops connect by themselves. */
  connect(): void {
    if (this.destroyed || this.status === 'unavailable') return;
    this.send0({ t: 'connect' });
  }

  /** Close the parent's socket (status goes back to `idle`; any room is left). */
  disconnect(): void {
    if (this.destroyed || this.standalone) return;
    this.cancelOp('cancelled');
    this.send0({ t: 'disconnect' });
  }

  /** Create a room (private unless `public: true`) and join it as host. */
  createRoom(opts: { public?: boolean } = {}): Promise<NetRoom | null> {
    return this.op((req) => ({ t: 'create', public: opts?.public === true, req }));
  }

  /** Join a room by code (any case, surrounding whitespace ignored). */
  joinRoom(code: string): Promise<NetRoom | null> {
    const c = normalizeRoomCode(code);
    if (c === null) {
      if (this.pending) return this.fail('busy');
      return this.fail('invalid');
    }
    return this.op((req) => ({ t: 'join', code: c, req }));
  }

  /** Join the oldest open public room of this game, or create a new public one. */
  quickMatch(): Promise<NetRoom | null> {
    return this.op((req) => ({ t: 'quick', req }));
  }

  /** Leave the current room (`left` follows). Also cancels a pending room op. */
  leave(): void {
    if (this.destroyed) return;
    this.cancelOp('cancelled'); // a late `joined` for it is left automatically
    if (this.state) this.send0({ t: 'leave' });
  }

  /**
   * Relay `data` to one peer (`to`) or to every other peer. Returns false when not in a room, when `to` isn't
   * another peer in the room, or when `data` isn't JSON-serialisable or is over 4096 bytes serialised.
   */
  send(data: unknown, to?: number): boolean {
    if (this.destroyed || !this.state) return false;
    if (to !== undefined && (!isPeerId(to) || to === this.state.me || !this.state.peers.some((p) => p.peer === to))) return false;
    const size = payloadSize(data);
    if (size === null || size > NET_MAX_PAYLOAD_BYTES) return false;
    this.send0(to === undefined ? { t: 'send', d: data } : { t: 'send', d: data, to });
    return true;
  }

  /** Lock or unlock the room (host only; no-op otherwise). Locked rooms refuse joins and quick match. */
  lock(locked: boolean): void {
    if (this.destroyed || !this.isHost) return;
    this.send0({ t: 'lock', locked: !!locked });
  }

  /** Remove a peer from the room (host only; not yourself). */
  kick(peer: number): void {
    if (this.destroyed || !this.isHost || !isPeerId(peer) || peer === this.state!.me) return;
    this.send0({ t: 'kick', peer });
  }

  /** Subscribe to an event; returns an unsubscribe function. */
  on<E extends NetEvent>(event: E, cb: NetEvents[E]): () => void {
    if (typeof cb !== 'function') return () => {};
    let set = this.handlers.get(event);
    if (!set) this.handlers.set(event, (set = new Set()));
    const fn = cb as unknown as (...args: never[]) => void;
    set.add(fn);
    return () => void this.handlers.get(event)?.delete(fn);
  }

  // ---------------------------------------------------------------------------------------------
  // Engine-internal
  // ---------------------------------------------------------------------------------------------

  /** Engine-internal: a `webgame:net-recv` message's `msg` arrived from the parent. Queued until `dispatch()`. */
  receive(msg: unknown): void {
    if (this.destroyed || this.standalone) return;
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof (msg as { t?: unknown }).t !== 'string') return;
    if (this.queue.length >= NET_MAX_QUEUE) {
      const i = this.queue.findIndex((q) => q.msg.t === 'msg' || q.msg.t === 'pong');
      this.queue.splice(i >= 0 ? i : 0, 1);
    }
    this.queue.push({ msg: msg as Record<string, unknown>, at: this.now() });
  }

  /** Engine-internal: apply queued messages and fire events (called at the start of a frame, before update). */
  dispatch(): void {
    if (this.destroyed || this.queue.length === 0) return;
    const q = this.queue;
    this.queue = [];
    for (const { msg, at } of q) {
      if (this.destroyed) return;
      this.apply(msg, at);
    }
  }

  /** Engine-internal: on engine destroy. Posts `disconnect`, stops pings, resolves a pending op null, drops handlers. */
  destroy(): void {
    if (this.destroyed) return;
    if (!this.standalone) this.send0({ t: 'disconnect' });
    this.destroyed = true;
    this.stopPings();
    this.cancelOp('destroyed');
    this.handlers.clear();
    this.queue = [];
    this.stale.clear();
  }

  // ---------------------------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------------------------

  private send0(msg: NetClientMessage): void {
    try {
      this.post({ type: 'webgame:net-send', msg });
    } catch {
      /* ignore */
    }
  }

  private fail(code: string): Promise<null> {
    this.lastError = code;
    return Promise.resolve(null);
  }

  private op(build: (req: string) => NetClientMessage): Promise<NetRoom | null> {
    if (this.destroyed) return Promise.resolve(null);
    if (this.status === 'unavailable') return this.fail('unavailable');
    if (this.pending) return this.fail('busy');
    if (this.state) return this.fail('in_room');
    const req = `r${++this.seq}`;
    const p = new Promise<NetRoom | null>((resolve) => {
      const timer = setTimeout(() => this.settle(null, 'timeout'), NET_OP_TIMEOUT_MS);
      this.pending = { req, resolve, timer };
    });
    this.send0(build(req)); // the parent opens its socket lazily on the first net-send
    return p;
  }

  /** Resolve the pending op (if any). `error` set → resolves null, `lastError = error`, the req becomes stale. */
  private settle(room: NetRoom | null, error?: string): boolean {
    const p = this.pending;
    if (!p) return false;
    this.pending = null;
    clearTimeout(p.timer);
    if (error !== undefined) {
      this.lastError = error;
      this.stale.add(p.req);
    }
    p.resolve(room);
    return true;
  }

  private cancelOp(code: string): boolean {
    return this.settle(null, code);
  }

  private emit<E extends NetEvent>(event: E, ...args: Parameters<NetEvents[E]>): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        (fn as unknown as (...a: unknown[]) => void)(...args);
      } catch (e) {
        console.error(`[pixelforge] net '${event}' handler threw:`, e);
      }
    }
  }

  private rebuildView(): void {
    const s = this.state;
    this.roomView = s
      ? {
          code: s.code, public: s.public, locked: s.locked, maxPlayers: s.maxPlayers,
          players: s.peers.map((p) => ({ peer: p.peer, name: p.name, isMe: p.peer === s.me, isHost: p.peer === s.host })),
        }
      : null;
  }

  private player(peer: number): NetPlayer | null {
    return this.roomView?.players.find((p) => p.peer === peer) ?? null;
  }

  /** Clear the room (if any) and emit `left` + `room`. */
  private clearRoom(reason: string): void {
    if (!this.state) return;
    this.state = null;
    this.rebuildView();
    this.emit('left', reason);
    this.emit('room', null);
  }

  private startPings(): void {
    if (this.pingTimer !== null) return;
    const ping = (): void => {
      if (this.destroyed || this.status !== 'online') return;
      const n = ++this.pingSeq;
      this.pings.set(n, this.now());
      if (this.pings.size > 8) this.pings.delete(this.pings.keys().next().value as number);
      this.send0({ t: 'ping', n });
    };
    this.pingTimer = setInterval(ping, NET_PING_INTERVAL_MS);
    ping();
  }

  private stopPings(): void {
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.pings.clear();
  }

  private apply(m: Record<string, unknown>, at: number): void {
    switch (m.t) {
      case 'status': {
        if (typeof m.status !== 'string' || !STATUSES.includes(m.status)) return;
        const status = m.status as NetStatus;
        const reason = typeof m.reason === 'string' && m.reason ? m.reason : null;
        const prev = this.status;
        this.status = status;
        this.reason = reason;
        if (status === 'online') this.startPings();
        else {
          this.stopPings();
          if (status !== 'connecting') this.rtt = null;
        }
        // Losing the connection (or going back to idle after one) ends any room and pending op.
        const lost = status === 'offline' || status === 'unavailable' || (status === 'idle' && (prev === 'online' || prev === 'connecting'));
        if (lost) {
          this.settle(null, reason ?? (status === 'idle' ? 'disconnected' : status));
          this.clearRoom('disconnected');
        }
        this.emit('status', status, reason);
        return;
      }
      case 'invite': {
        const code = normalizeRoomCode(m.code);
        if (code === null || this.invite !== null) return;
        this.invite = code;
        this.emit('invite', code);
        return;
      }
      case 'joined': {
        const req = typeof m.req === 'string' ? m.req : undefined;
        if (req !== undefined && this.stale.has(req)) {
          this.stale.delete(req);
          this.send0({ t: 'leave' }); // the game already got null for this op
          return;
        }
        const r = m.room as Record<string, unknown> | null;
        if (!r || typeof r !== 'object' || typeof r.code !== 'string' || !isPeerId(r.you) || !Array.isArray(r.peers)) return;
        const peers: { peer: number; name: string }[] = [];
        for (const p of r.peers as unknown[]) {
          const pp = p as { peer?: unknown; name?: unknown } | null;
          if (!pp || !isPeerId(pp.peer) || peers.some((x) => x.peer === pp.peer)) continue;
          peers.push({ peer: pp.peer, name: cleanName(pp.name, pp.peer) });
        }
        if (!peers.some((p) => p.peer === r.you)) peers.push({ peer: r.you, name: cleanName('', r.you) });
        peers.sort((a, b) => a.peer - b.peer);
        this.state = {
          code: r.code,
          public: r.public === true,
          locked: r.locked === true,
          maxPlayers: typeof r.maxPlayers === 'number' && Number.isInteger(r.maxPlayers) ? r.maxPlayers : peers.length,
          host: isPeerId(r.host) ? r.host : peers[0]!.peer,
          me: r.you,
          peers,
        };
        this.rebuildView();
        this.emit('room', this.roomView);
        if (this.pending && (req === undefined || req === this.pending.req)) this.settle(this.roomView);
        return;
      }
      case 'peer-join': {
        const p = m.peer as { peer?: unknown; name?: unknown } | null;
        if (!this.state || !p || !isPeerId(p.peer) || this.state.peers.some((x) => x.peer === p.peer)) return;
        this.state.peers.push({ peer: p.peer, name: cleanName(p.name, p.peer) });
        this.state.peers.sort((a, b) => a.peer - b.peer);
        this.rebuildView();
        this.emit('join', this.player(p.peer)!);
        this.emit('room', this.roomView);
        return;
      }
      case 'peer-leave': {
        const s = this.state;
        if (!s || !isPeerId(m.peer)) return;
        const pl = this.player(m.peer);
        if (!pl || m.peer === s.me) return;
        s.peers = s.peers.filter((x) => x.peer !== m.peer);
        this.rebuildView();
        this.emit('leave', pl, typeof m.reason === 'string' ? m.reason : 'left');
        this.emit('room', this.roomView);
        return;
      }
      case 'host': {
        const s = this.state;
        if (!s || !isPeerId(m.peer) || !s.peers.some((x) => x.peer === m.peer) || s.host === m.peer) return;
        s.host = m.peer;
        this.rebuildView();
        this.emit('host', m.peer);
        this.emit('room', this.roomView);
        return;
      }
      case 'locked': {
        const s = this.state;
        if (!s || typeof m.locked !== 'boolean' || s.locked === m.locked) return;
        s.locked = m.locked;
        this.rebuildView();
        this.emit('room', this.roomView);
        return;
      }
      case 'msg': {
        if (!this.state || !isPeerId(m.from)) return;
        this.emit('message', m.from, m.d);
        return;
      }
      case 'left': {
        this.clearRoom(typeof m.reason === 'string' && m.reason ? m.reason : 'left');
        return;
      }
      case 'error': {
        if (typeof m.code !== 'string' || !m.code) return;
        const req = typeof m.req === 'string' ? m.req : undefined;
        if (req !== undefined && this.stale.delete(req)) return; // already resolved (timeout / cancelled)
        this.lastError = m.code;
        if (this.pending && req === this.pending.req) this.settle(null, m.code);
        this.emit('error', m.code);
        return;
      }
      case 'pong': {
        if (typeof m.n !== 'number') return;
        const sent = this.pings.get(m.n);
        if (sent === undefined) return;
        this.pings.delete(m.n);
        const sample = Math.max(0, at - sent);
        this.rtt = this.rtt === null ? sample : this.rtt + NET_RTT_ALPHA * (sample - this.rtt);
        return;
      }
    }
  }
}

/** A timestamped snapshot kept by `NetInterpolator`. */
export interface NetSnapshot<T> { time: number; state: T }

export interface NetInterpolatorOptions {
  /** Most snapshots kept (default and max 32). */
  max?: number;
  /** Numeric keys holding angles in radians: interpolated along the shortest arc. */
  angles?: string[];
}

/**
 * Snapshot buffer for a remote entity. `push(time, state)` as snapshots arrive (time in seconds, e.g.
 * `engine.time` at arrival or a sender timestamp), then draw `sample(engine.time - 0.1)`: numeric fields of
 * the two snapshots around `renderTime` are linearly interpolated, other fields come from the newer one.
 * Before the oldest snapshot it returns the oldest; at or after the newest it returns the newest (no
 * extrapolation). Keeps at most 32 snapshots.
 */
export class NetInterpolator<T extends object = Record<string, unknown>> {
  static readonly MAX_SNAPSHOTS = 32;
  private readonly buf: NetSnapshot<T>[] = [];
  private readonly max: number;
  private readonly angles: Set<string>;

  constructor(opts: NetInterpolatorOptions = {}) {
    const m = Math.floor(Number(opts?.max ?? NetInterpolator.MAX_SNAPSHOTS));
    this.max = Number.isFinite(m) ? Math.min(NetInterpolator.MAX_SNAPSHOTS, Math.max(2, m)) : NetInterpolator.MAX_SNAPSHOTS;
    this.angles = new Set(opts?.angles ?? []);
  }

  /** Add a snapshot. Out-of-order snapshots are inserted in time order; the same time replaces. */
  push(time: number, state: T): void {
    if (!Number.isFinite(time) || !state || typeof state !== 'object') return;
    const b = this.buf;
    let i = b.length;
    while (i > 0 && b[i - 1]!.time > time) i--;
    if (i > 0 && b[i - 1]!.time === time) b[i - 1] = { time, state };
    else b.splice(i, 0, { time, state });
    while (b.length > this.max) b.shift();
  }

  /** The interpolated state at `renderTime`, or null when empty. Always a new object. */
  sample(renderTime: number): T | null {
    const b = this.buf;
    if (b.length === 0) return null;
    const first = b[0]!;
    const last = b[b.length - 1]!;
    if (!(renderTime > first.time)) return { ...first.state };
    if (renderTime >= last.time) return { ...last.state };
    let j = 1;
    while (b[j]!.time < renderTime) j++;
    const a = b[j - 1]!;
    const c = b[j]!;
    const f = (renderTime - a.time) / (c.time - a.time);
    const out = { ...c.state } as Record<string, unknown>;
    const from = a.state as Record<string, unknown>;
    for (const k of Object.keys(out)) {
      const x = from[k];
      const y = out[k];
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (this.angles.has(k)) {
        let d = (y - x) % (Math.PI * 2);
        if (d > Math.PI) d -= Math.PI * 2;
        else if (d < -Math.PI) d += Math.PI * 2;
        out[k] = x + d * f;
      } else out[k] = x + (y - x) * f;
    }
    return out as T;
  }

  /** The newest snapshot's state (not a copy), or null. */
  get latest(): T | null {
    return this.buf.length ? this.buf[this.buf.length - 1]!.state : null;
  }
  /** The newest snapshot's time, or null. */
  get newestTime(): number | null {
    return this.buf.length ? this.buf[this.buf.length - 1]!.time : null;
  }
  /** Number of snapshots kept. */
  get size(): number {
    return this.buf.length;
  }
  /** Drop every snapshot (e.g. on respawn or teleport). */
  clear(): void {
    this.buf.length = 0;
  }
}
