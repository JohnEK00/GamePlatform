import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Net, NetInterpolator, NET_MAX_PAYLOAD_BYTES, NET_OP_TIMEOUT_MS, NET_PING_INTERVAL_MS, normalizeRoomCode, payloadSize,
  type NetClientMessage, type NetRoom,
} from '../src/net';
import { Engine } from '../src/engine';
import type { PlatformMessage } from '../src/platform';

/** A Net wired to a fake parent: `sent` holds the posted net messages, `recv` delivers + dispatches. */
function fakeNet(opts: { parent?: boolean; now?: () => number } = {}) {
  const sent: NetClientMessage[] = [];
  const posts: PlatformMessage[] = [];
  const net = new Net({
    post: (m) => {
      posts.push(m);
      if (m.type === 'webgame:net-send') sent.push(m.msg);
    },
    hasParent: () => opts.parent ?? true,
    now: opts.now,
  });
  const recv = (...msgs: unknown[]): void => {
    for (const m of msgs) net.receive(m);
    net.dispatch();
  };
  /** Last posted message carrying a `req`. */
  const lastReq = (): string => {
    for (let i = sent.length - 1; i >= 0; i--) {
      const r = (sent[i] as { req?: string }).req;
      if (r) return r;
    }
    throw new Error('no req sent');
  };
  return { net, sent, posts, recv, lastReq };
}

const room = (req: string | undefined, you = 1, extra: Partial<Record<string, unknown>> = {}) => ({
  t: 'joined',
  ...(req ? { req } : {}),
  room: {
    code: 'ABC234', public: false, locked: false, maxPlayers: 4, host: 1, you,
    peers: [{ peer: 1, name: 'Ann' }, ...(you > 1 ? [{ peer: you, name: 'Bo' }] : [])],
    ...extra,
  },
});

/** Settle microtasks. */
const flush = () => new Promise<void>((r) => queueMicrotask(r));

describe('net status', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is unavailable/standalone immediately without a parent and never posts', async () => {
    const { net, posts, recv } = fakeNet({ parent: false });
    expect(net.status).toBe('unavailable');
    expect(net.reason).toBe('standalone');
    expect(net.available).toBe(false);
    expect(net.room).toBeNull();
    expect(net.players).toEqual([]);
    await expect(net.createRoom()).resolves.toBeNull();
    expect(net.lastError).toBe('unavailable');
    await expect(net.quickMatch()).resolves.toBeNull();
    net.connect();
    net.disconnect();
    expect(net.send({ a: 1 })).toBe(false);
    recv({ t: 'status', status: 'online' }); // ignored standalone
    expect(net.status).toBe('unavailable');
    net.destroy();
    expect(posts).toEqual([]);
  });

  it('starts idle with a parent and follows status messages at dispatch time', () => {
    const { net } = fakeNet();
    expect(net.status).toBe('idle');
    expect(net.reason).toBeNull();
    const seen: unknown[] = [];
    net.on('status', (s, r) => seen.push([s, r]));
    net.receive({ t: 'status', status: 'unavailable', reason: 'signin' });
    expect(net.status).toBe('idle'); // not before dispatch
    net.dispatch();
    expect(net.status).toBe('unavailable');
    expect(net.reason).toBe('signin');
    expect(net.available).toBe(false);
    expect(seen).toEqual([['unavailable', 'signin']]);
  });

  it('ignores malformed messages and unknown statuses', () => {
    const { net, recv } = fakeNet();
    recv(null, 5, 'x', [1], { t: 1 }, { t: 'status', status: 'weird' }, { t: 'status' });
    expect(net.status).toBe('idle');
  });

  it('records an invite once and emits it', () => {
    const { net, recv } = fakeNet();
    const codes: string[] = [];
    net.on('invite', (c) => codes.push(c));
    recv({ t: 'invite', code: 'bad' }, { t: 'invite', code: ' abc234 ' }, { t: 'invite', code: 'ZZZZZZ' });
    expect(net.invite).toBe('ABC234');
    expect(codes).toEqual(['ABC234']);
  });

  it('connect / disconnect post parent-local messages', () => {
    const { net, sent } = fakeNet();
    net.connect();
    net.disconnect();
    expect(sent).toEqual([{ t: 'connect' }, { t: 'disconnect' }]);
  });

  it('connect is a no-op while unavailable (e.g. studio)', () => {
    const { net, sent, recv } = fakeNet();
    recv({ t: 'status', status: 'unavailable', reason: 'studio' });
    net.connect();
    expect(sent).toEqual([]);
  });
});

describe('net room ops', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('createRoom posts create with a req and resolves on the matching joined', async () => {
    const { net, sent, recv, lastReq } = fakeNet();
    const p = net.createRoom({ public: true });
    expect(sent).toEqual([{ t: 'create', public: true, req: lastReq() }]);
    recv({ t: 'status', status: 'connecting' }, { t: 'status', status: 'online' });
    recv(room('other-req')); // not ours: state is updated, but the op stays pending? (a different req)
    expect(net.room?.code).toBe('ABC234');
    let settled = false;
    void p.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    recv({ t: 'left', reason: 'left' });
    recv(room(lastReq()));
    const r = (await p) as NetRoom;
    expect(r.code).toBe('ABC234');
    expect(r.players).toEqual([{ peer: 1, name: 'Ann', isMe: true, isHost: true }]);
    expect(net.me).toBe(1);
    expect(net.host).toBe(1);
    expect(net.isHost).toBe(true);
    net.destroy();
  });

  it('createRoom defaults to private', () => {
    const { net, sent } = fakeNet();
    void net.createRoom();
    expect(sent[0]).toMatchObject({ t: 'create', public: false });
  });

  it('a second op while one is pending resolves null with busy', async () => {
    const { net, sent, recv, lastReq } = fakeNet();
    const p1 = net.quickMatch();
    await expect(net.createRoom()).resolves.toBeNull();
    expect(net.lastError).toBe('busy');
    await expect(net.joinRoom('ABC234')).resolves.toBeNull();
    await expect(net.joinRoom('nope')).resolves.toBeNull();
    expect(net.lastError).toBe('busy');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ t: 'quick' });
    recv(room(lastReq()));
    await expect(p1).resolves.toMatchObject({ code: 'ABC234' });
  });

  it('joinRoom uppercases and trims, and rejects invalid codes locally', async () => {
    const { net, sent } = fakeNet();
    for (const bad of ['', 'ABC23', 'ABC2345', 'ABCI23', 'ABC0O1', 'ABC 23']) {
      await expect(net.joinRoom(bad)).resolves.toBeNull();
      expect(net.lastError).toBe('invalid');
    }
    await expect(net.joinRoom(5 as unknown as string)).resolves.toBeNull();
    expect(sent).toEqual([]);
    void net.joinRoom('  abc234\n');
    expect(sent[0]).toMatchObject({ t: 'join', code: 'ABC234' });
  });

  it('resolves null on a matching error with lastError = the code, and emits error', async () => {
    const { net, recv, lastReq } = fakeNet();
    const errs: string[] = [];
    net.on('error', (c) => errs.push(c));
    const p = net.joinRoom('ABC234');
    recv({ t: 'error', code: 'full', req: 'someone-else' });
    expect(net.lastError).toBe('full');
    let settled = false;
    void p.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    recv({ t: 'error', code: 'not_found', req: lastReq() });
    await expect(p).resolves.toBeNull();
    expect(net.lastError).toBe('not_found');
    expect(errs).toEqual(['full', 'not_found']);
  });

  it('in_room resolves null; ops while in a room resolve in_room locally', async () => {
    const { net, recv, lastReq, sent } = fakeNet();
    const p = net.quickMatch();
    recv({ t: 'error', code: 'in_room', req: lastReq() });
    await expect(p).resolves.toBeNull();
    expect(net.lastError).toBe('in_room');
    recv(room(undefined));
    const n = sent.length;
    await expect(net.createRoom()).resolves.toBeNull();
    expect(net.lastError).toBe('in_room');
    expect(sent).toHaveLength(n);
  });

  it('times out after 10 s; a late joined for it is left automatically', async () => {
    const { net, sent, recv, lastReq } = fakeNet();
    const p = net.createRoom();
    const req = lastReq();
    vi.advanceTimersByTime(NET_OP_TIMEOUT_MS - 1);
    let settled = false;
    void p.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    vi.advanceTimersByTime(1);
    await expect(p).resolves.toBeNull();
    expect(net.lastError).toBe('timeout');
    const rooms: unknown[] = [];
    net.on('room', (r) => rooms.push(r));
    recv(room(req));
    expect(net.room).toBeNull();
    expect(rooms).toEqual([]);
    expect(sent[sent.length - 1]).toEqual({ t: 'leave' });
    // the matching `left` arrives while not in a room: nothing happens
    const left: string[] = [];
    net.on('left', (r) => left.push(r));
    recv({ t: 'left', reason: 'left' });
    expect(left).toEqual([]);
  });

  it('a late error for a timed-out op is ignored', async () => {
    const { net, recv, lastReq } = fakeNet();
    const p = net.createRoom();
    const req = lastReq();
    vi.advanceTimersByTime(NET_OP_TIMEOUT_MS);
    await p;
    recv({ t: 'error', code: 'server_full', req });
    expect(net.lastError).toBe('timeout');
  });

  it('status offline / unavailable resolves the pending op null', async () => {
    const { net, recv } = fakeNet();
    const p = net.createRoom();
    recv({ t: 'status', status: 'connecting' }, { t: 'status', status: 'offline', reason: 'failed' });
    await expect(p).resolves.toBeNull();
    expect(net.lastError).toBe('failed');
    expect(net.status).toBe('offline');
    // offline still allows a retry (the parent reconnects lazily)
    const p2 = net.quickMatch();
    recv({ t: 'status', status: 'unavailable', reason: 'unsupported' });
    await expect(p2).resolves.toBeNull();
    expect(net.lastError).toBe('unsupported');
  });

  it('the initial idle does not cancel an op; idle after online does', async () => {
    const { net, recv } = fakeNet();
    const p = net.quickMatch();
    recv({ t: 'status', status: 'idle' });
    let settled = false;
    void p.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);
    recv({ t: 'status', status: 'online' }, { t: 'status', status: 'idle' });
    await expect(p).resolves.toBeNull();
    net.destroy();
  });

  it('leave() cancels a pending op and posts leave only when in a room', async () => {
    const { net, sent, recv } = fakeNet();
    const p = net.quickMatch();
    net.leave();
    await expect(p).resolves.toBeNull();
    expect(net.lastError).toBe('cancelled');
    expect(sent.map((m) => m.t)).toEqual(['quick']);
    recv(room(undefined));
    net.leave();
    expect(sent[sent.length - 1]).toEqual({ t: 'leave' });
    expect(net.room).not.toBeNull(); // cleared when `left` is dispatched
    recv({ t: 'left', reason: 'left' });
    expect(net.room).toBeNull();
  });

  it('destroy posts disconnect, resolves the pending op null and drops handlers', async () => {
    const { net, sent, recv } = fakeNet();
    const calls: unknown[] = [];
    net.on('status', () => calls.push(1));
    const p = net.createRoom();
    net.destroy();
    await expect(p).resolves.toBeNull();
    expect(sent[sent.length - 1]).toEqual({ t: 'disconnect' });
    recv({ t: 'status', status: 'online' });
    expect(calls).toEqual([]);
    expect(net.status).toBe('idle');
    await expect(net.quickMatch()).resolves.toBeNull();
    expect(net.send(1)).toBe(false);
    net.destroy(); // idempotent
    expect(sent.filter((m) => m.t === 'disconnect')).toHaveLength(1);
  });
});

describe('net send', () => {
  it('returns false when not in a room', () => {
    const { net, sent } = fakeNet();
    expect(net.send({ x: 1 })).toBe(false);
    expect(sent).toEqual([]);
  });

  it('enforces JSON serialisation and the 4096-byte limit (UTF-8)', () => {
    const { net, sent, recv } = fakeNet();
    recv(room(undefined, 2));
    expect(net.send({ x: 1 })).toBe(true);
    expect(net.send([1, 'a', null])).toBe(true);
    expect(sent[sent.length - 1]).toEqual({ t: 'send', d: [1, 'a', null] });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(net.send(cyclic)).toBe(false);
    expect(net.send(undefined)).toBe(false);
    expect(net.send(() => 1)).toBe(false);
    expect(net.send(Symbol('s'))).toBe(false);
    expect(net.send(10n as unknown)).toBe(false);
    // exactly 4096 bytes serialised: a string of 4094 chars plus the two quotes
    expect(net.send('a'.repeat(NET_MAX_PAYLOAD_BYTES - 2))).toBe(true);
    expect(net.send('a'.repeat(NET_MAX_PAYLOAD_BYTES - 1))).toBe(false);
    // multi-byte characters count as bytes, not code units
    expect(payloadSize('é')).toBe(4);
    expect(net.send('é'.repeat(2047))).toBe(true); // 4094 + 2
    expect(net.send('é'.repeat(2048))).toBe(false);
  });

  it('to must be another peer in the room', () => {
    const { net, sent, recv } = fakeNet();
    recv(room(undefined, 2));
    expect(net.send('hi', 1)).toBe(true);
    expect(sent[sent.length - 1]).toEqual({ t: 'send', d: 'hi', to: 1 });
    expect(net.send('hi', 2)).toBe(false); // myself
    expect(net.send('hi', 7)).toBe(false); // unknown
    expect(net.send('hi', 1.5)).toBe(false);
  });
});

describe('net dispatch', () => {
  it('queues messages until dispatch, in arrival order', () => {
    const { net } = fakeNet();
    const log: string[] = [];
    net.on('room', (r) => log.push(`room:${r ? r.players.length : 'null'}`));
    net.on('message', (from, d) => log.push(`msg:${from}:${JSON.stringify(d)}`));
    net.receive(room(undefined));
    net.receive({ t: 'peer-join', peer: { peer: 2, name: 'Bo' } });
    net.receive({ t: 'msg', from: 2, d: { hello: 1 } });
    expect(net.queued).toBe(3);
    expect(net.room).toBeNull();
    expect(log).toEqual([]);
    net.dispatch();
    expect(net.queued).toBe(0);
    expect(log).toEqual(['room:1', 'room:2', 'msg:2:{"hello":1}']);
  });

  it('a throwing handler is logged and does not stop the others', () => {
    const { net, recv } = fakeNet();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const seen: string[] = [];
    net.on('status', () => {
      throw new Error('boom');
    });
    net.on('status', (s) => seen.push(s));
    recv({ t: 'status', status: 'connecting' }, { t: 'status', status: 'idle' });
    expect(seen).toEqual(['connecting', 'idle']);
    expect(err).toHaveBeenCalledTimes(2);
    err.mockRestore();
  });

  it('on() returns an unsubscribe function', () => {
    const { net, recv } = fakeNet();
    const seen: string[] = [];
    const off = net.on('status', (s) => seen.push(s));
    recv({ t: 'status', status: 'connecting' });
    off();
    recv({ t: 'status', status: 'idle' });
    expect(seen).toEqual(['connecting']);
  });

  it('drops relayed messages when not in a room', () => {
    const { net, recv } = fakeNet();
    const got: unknown[] = [];
    net.on('message', (...a) => got.push(a));
    recv({ t: 'msg', from: 2, d: 1 });
    expect(got).toEqual([]);
  });

  it('the engine queues webgame:net-recv from window.parent only (applied at the next frame)', () => {
    const parent = {};
    vi.stubGlobal('window', { parent });
    try {
      const e = Object.create(Engine.prototype) as Engine;
      const { net } = fakeNet();
      Object.assign(e, { net });
      const onMessage = (e as unknown as { onMessage(ev: { data: unknown; source: unknown }): void }).onMessage.bind(e);
      onMessage({ data: { type: 'webgame:net-recv', msg: { t: 'status', status: 'online' } }, source: {} });
      expect(net.queued).toBe(0);
      onMessage({ data: { type: 'webgame:net-recv', msg: { t: 'status', status: 'connecting' } }, source: parent });
      onMessage({ data: { type: 'webgame:net-recv', msg: 'junk' }, source: parent });
      expect(net.queued).toBe(1);
      expect(net.status).toBe('idle');
      net.dispatch();
      expect(net.status).toBe('connecting');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the engine frame loop dispatches net before the first update step', async () => {
    // tick and step are instance fields: check the source order instead of booting WebGL.
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/engine.ts', import.meta.url), 'utf8');
    const tick = src.slice(src.indexOf('private readonly tick = '), src.indexOf('private readonly step = '));
    expect(tick.indexOf('this.net.dispatch()')).toBeGreaterThan(0);
    expect(tick.indexOf('this.net.dispatch()')).toBeLessThan(tick.indexOf('this.stepper.advance'));
    expect(tick.indexOf('this.net.dispatch()')).toBeLessThan(tick.indexOf("this.state === 'loading'"));
  });
});

describe('net players and host', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('tracks joins, leaves and host migration with events', () => {
    const { net, recv } = fakeNet();
    const log: unknown[] = [];
    net.on('join', (p) => log.push(['join', p]));
    net.on('leave', (p, r) => log.push(['leave', p.peer, r]));
    net.on('host', (h) => log.push(['host', h]));
    recv(room(undefined, 2));
    expect(net.players.map((p) => [p.peer, p.isMe, p.isHost])).toEqual([[1, false, true], [2, true, false]]);
    expect(net.isHost).toBe(false);
    recv({ t: 'peer-join', peer: { peer: 3, name: '  Cy\u202e ' } });
    expect(log[0]).toEqual(['join', { peer: 3, name: 'Cy', isMe: false, isHost: false }]);
    recv({ t: 'peer-join', peer: { peer: 3, name: 'dup' } }); // duplicate ignored
    expect(net.players).toHaveLength(3);
    recv({ t: 'peer-leave', peer: 1, reason: 'disconnected' }, { t: 'host', peer: 2 });
    expect(log.slice(1)).toEqual([['leave', 1, 'disconnected'], ['host', 2]]);
    expect(net.host).toBe(2);
    expect(net.isHost).toBe(true);
    expect(net.players.map((p) => [p.peer, p.isHost])).toEqual([[2, true], [3, false]]);
    recv({ t: 'host', peer: 99 }); // unknown peer ignored
    expect(net.host).toBe(2);
  });

  it('room is a new object after each change and emits room', () => {
    const { net, recv } = fakeNet();
    const rooms: (NetRoom | null)[] = [];
    net.on('room', (r) => rooms.push(r));
    recv(room(undefined));
    const r1 = net.room;
    recv({ t: 'locked', locked: true });
    expect(net.room).not.toBe(r1);
    expect(net.room?.locked).toBe(true);
    expect(r1?.locked).toBe(false);
    recv({ t: 'locked', locked: true }); // no change, no event
    expect(rooms).toHaveLength(2);
  });

  it('lock and kick are host only', () => {
    const { net, sent, recv } = fakeNet();
    net.lock(true);
    net.kick(2);
    expect(sent).toEqual([]);
    recv(room(undefined, 2)); // host is 1, I am 2
    net.lock(true);
    net.kick(1);
    expect(sent).toEqual([]);
    recv({ t: 'host', peer: 2 });
    net.lock(true);
    net.kick(2); // not myself
    net.kick(1);
    expect(sent).toEqual([{ t: 'lock', locked: true }, { t: 'kick', peer: 1 }]);
  });

  it('left (kicked) clears the room and emits left + room null', () => {
    const { net, recv } = fakeNet();
    const log: unknown[] = [];
    net.on('left', (r) => log.push(['left', r]));
    net.on('room', (r) => log.push(['room', r && r.code]));
    recv(room(undefined));
    recv({ t: 'left', reason: 'kicked' });
    expect(log).toEqual([['room', 'ABC234'], ['left', 'kicked'], ['room', null]]);
    expect(net.room).toBeNull();
    expect(net.me).toBeNull();
    expect(net.host).toBeNull();
    expect(net.isHost).toBe(false);
    expect(net.players).toEqual([]);
  });

  it('offline clears the room (left: disconnected) and the parent-synthesised left is not repeated', () => {
    const { net, recv } = fakeNet();
    const left: string[] = [];
    net.on('left', (r) => left.push(r));
    recv({ t: 'status', status: 'online' }, room(undefined));
    recv({ t: 'status', status: 'offline', reason: 'disconnected' }, { t: 'left', reason: 'disconnected' });
    expect(left).toEqual(['disconnected']);
    expect(net.room).toBeNull();
    expect(net.status).toBe('offline');
    expect(net.reason).toBe('disconnected');
    net.destroy();
  });

  it('the parent-synthesised left (before the status) clears the room', () => {
    const { net, recv } = fakeNet();
    const left: string[] = [];
    net.on('left', (r) => left.push(r));
    recv(room(undefined), { t: 'left', reason: 'disconnected' }, { t: 'status', status: 'offline', reason: 'server_full' });
    expect(left).toEqual(['disconnected']);
    expect(net.reason).toBe('server_full');
  });

  it('a name-less or nameless peer gets a fallback name; names are cut to 32 code points', () => {
    const { net, recv } = fakeNet();
    recv({ t: 'joined', room: { code: 'ABC234', public: true, locked: false, maxPlayers: 8, host: 1, you: 2, peers: [{ peer: 1, name: '' }, { peer: 2, name: 'x'.repeat(40) }] } });
    expect(net.players.map((p) => p.name)).toEqual(['Player 1', 'x'.repeat(32)]);
    expect(net.room?.public).toBe(true);
    expect(net.room?.maxPlayers).toBe(8);
  });
});

describe('net pings', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('pings every 2 s while online and smooths rtt (EMA 0.25)', () => {
    let t = 1000;
    const { net, sent, recv } = fakeNet({ now: () => t });
    recv({ t: 'status', status: 'online' });
    const pings = () => sent.filter((m) => m.t === 'ping') as { t: 'ping'; n: number }[];
    expect(pings()).toHaveLength(1); // an immediate first ping
    t += 100;
    recv({ t: 'pong', n: pings()[0]!.n });
    expect(net.rtt).toBe(100);
    vi.advanceTimersByTime(NET_PING_INTERVAL_MS);
    expect(pings()).toHaveLength(2);
    t += 20;
    net.receive({ t: 'pong', n: pings()[1]!.n }); // RTT measured on arrival, applied at dispatch
    t += 500;
    expect(net.rtt).toBe(100);
    net.dispatch();
    expect(net.rtt).toBe(100 + 0.25 * (20 - 100));
    recv({ t: 'pong', n: 12345 }); // unknown ping ignored
    expect(net.rtt).toBe(80);
    recv({ t: 'status', status: 'offline', reason: 'disconnected' });
    expect(net.rtt).toBeNull();
    vi.advanceTimersByTime(NET_PING_INTERVAL_MS * 3);
    expect(pings()).toHaveLength(2);
  });

  it('destroy stops pings', () => {
    const { net, sent, recv } = fakeNet();
    recv({ t: 'status', status: 'online' });
    net.destroy();
    vi.advanceTimersByTime(NET_PING_INTERVAL_MS * 3);
    expect(sent.filter((m) => m.t === 'ping')).toHaveLength(1);
  });
});

describe('normalizeRoomCode', () => {
  it('accepts 6 alphabet characters in any case, trimmed', () => {
    expect(normalizeRoomCode(' xyz789 ')).toBe('XYZ789');
    expect(normalizeRoomCode('ABCDEF')).toBe('ABCDEF');
    expect(normalizeRoomCode('ABCDE1')).toBeNull(); // 1 is not in the alphabet
    expect(normalizeRoomCode('ABCDEI')).toBeNull();
    expect(normalizeRoomCode(null)).toBeNull();
  });
});

describe('NetInterpolator', () => {
  it('returns null when empty and the only snapshot otherwise', () => {
    const it = new NetInterpolator<{ x: number }>();
    expect(it.sample(1)).toBeNull();
    it.push(1, { x: 5 });
    expect(it.sample(0)).toEqual({ x: 5 });
    expect(it.sample(9)).toEqual({ x: 5 });
  });

  it('interpolates numeric fields and takes the rest from the newer snapshot', () => {
    const it = new NetInterpolator<{ x: number; y: number; anim: string; alive: boolean }>();
    it.push(1, { x: 0, y: 10, anim: 'run', alive: true });
    it.push(2, { x: 10, y: 20, anim: 'jump', alive: false });
    expect(it.sample(1.25)).toEqual({ x: 2.5, y: 12.5, anim: 'jump', alive: false });
    expect(it.sample(1)).toEqual({ x: 0, y: 10, anim: 'run', alive: true });
  });

  it('clamps to the newest when ahead and the oldest when behind', () => {
    const it = new NetInterpolator<{ x: number }>();
    it.push(1, { x: 0 });
    it.push(2, { x: 10 });
    expect(it.sample(2.05)).toEqual({ x: 10 });
    expect(it.sample(5)).toEqual({ x: 10 });
    expect(it.sample(0.5)).toEqual({ x: 0 });
  });

  it('picks the right pair among many and handles out-of-order pushes', () => {
    const it = new NetInterpolator<{ x: number }>();
    it.push(3, { x: 30 });
    it.push(1, { x: 10 });
    it.push(2, { x: 20 });
    it.push(2, { x: 22 }); // same time replaces
    expect(it.size).toBe(3);
    expect(it.sample(2.5)).toEqual({ x: 26 });
    expect(it.sample(1.5)).toEqual({ x: 16 });
    expect(it.latest).toEqual({ x: 30 });
    expect(it.newestTime).toBe(3);
  });

  it('keeps at most 32 snapshots', () => {
    const it = new NetInterpolator<{ x: number }>();
    for (let i = 0; i < 40; i++) it.push(i, { x: i });
    expect(it.size).toBe(32);
    expect(it.sample(0)).toEqual({ x: 8 }); // the oldest kept
    it.clear();
    expect(it.size).toBe(0);
  });

  it('returns a copy and interpolates angle keys along the shortest arc', () => {
    const it = new NetInterpolator<{ a: number; x: number }>({ angles: ['a'] });
    const s = { a: Math.PI - 0.1, x: 0 };
    it.push(0, s);
    it.push(1, { a: -Math.PI + 0.1, x: 1 });
    const mid = it.sample(0.5)!;
    expect(Math.abs(Math.abs(mid.a) - Math.PI)).toBeLessThan(1e-9);
    const first = it.sample(-1)!;
    expect(first).toEqual(s);
    expect(first).not.toBe(s);
  });

  it('ignores invalid pushes', () => {
    const it = new NetInterpolator();
    it.push(NaN, { x: 1 });
    it.push(1, null as unknown as Record<string, unknown>);
    expect(it.size).toBe(0);
  });
});
