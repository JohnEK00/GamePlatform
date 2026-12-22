// Lantern Link — a co-op puzzle platformer for 1–4 players (F060). Pressure plates hold doors open only
// while someone (or a crate) stands on them, players stand on each other's heads, one player carries a
// lantern whose light makes glass bridges solid in the dark, and everyone has to reach the exit door.
// Every level also has a solo route (push a crate onto the plate), so offline play always works.
//
// Netcode (docs/features/F060-online-multiplayer.md, "Lantern Link"):
// - each client is authoritative for its own character and sends it at 20 Hz:
//     { t:'p', l, x, y, vx, vy, f, g, d }
// - the host is authoritative for the shared world (plates, doors, crates, the lantern holder, gems,
//   level time, transitions). It broadcasts { t:'w', ... } at 10 Hz plus the events 'gem', 'clear',
//   'lvl', 'done' and 'room'; a late joiner gets { t:'full', ... } on 'join'.
// - clients ask the host for shared changes: 'grab', 'drop', 'push', 'take', 'reset'.
// - other characters and crates are drawn through a NetInterpolator at engine.time - 0.1, and the
//   local physics treats other players' interpolated boxes as one-way tops (head standing).
// - host migration: every client mirrors the world, so the new host just carries on from it.
// Levels live in assets/levels.json; all art is drawn procedurally at load.

const W = 480;
const H = 270;
const T = 16;

// physics tuning (max jump ≈ 40 px: 2 tiles alone, 3 tiles from a crate or a friend's head)
const GRAV = 900;
const RUN = 110;
const JUMP_V = 270;
const JUMP_CUT = 110;
const CRATE_SPEED = 55;
const BRIDGE_R = 72; // lantern light that makes glass bridges solid
const LIGHT_R = 92; // visible lantern light
const INTERP_DELAY = 0.1;
const PW = 10; // player box
const PH = 14;

// tile ids
const ROCK = 1;
const LEDGE = 2;
const SPIKES = 3;
const BRIDGE_ON = 4;
const BRIDGE_OFF = 5;
const TILE_LEGEND = { '#': ROCK, '=': LEDGE, '^': SPIKES, '~': BRIDGE_OFF };

// sprite sheet frames (16×16)
const F = {
  rock: 0, rockTop: 1, ledge: 2, spikes: 3, bridgeOn: 4, bridgeOff: 5, crate: 6, plateUp: 7,
  plateDown: 8, door: 9, exitTop: 10, exitBottom: 11, gem: [12, 13, 14, 13], lantern: 15,
  player: (colour, pose) => 16 + (colour % 4) * 4 + pose, // pose: 0 idle, 1 run1, 2 run2, 3 jump
};

const COLOURS = [
  { name: 'teal', c: '#3fd0c9', d: '#1f7f86', l: '#b8fff4' },
  { name: 'coral', c: '#ff6f7d', d: '#a83a5a', l: '#ffd0d4' },
  { name: 'violet', c: '#a98bff', d: '#5b4bb0', l: '#e6dcff' },
  { name: 'lime', c: '#b9e05a', d: '#5f8a2c', l: '#f0ffc2' },
];
const INK = '#120f24';
const AMBER = '#ffcf6a';

// ------------------------------------------------------------------ art

const LAMPLING_TOP = [
  '................',
  '................',
  '.....kkkkkk.....',
  '....kcccccLk....',
  '...kccccccLLk...',
  '...kcccccccck...',
  '..kcckkkkkkcck..',
  '..kckwwkkwwkck..',
  '..kckwykkywkck..',
  '..kcckkkkkkcck..',
  '...kccccccccdk..',
  '...kdccccccddk..',
];
const LAMPLING_LEGS = [
  ['....kddddddk....', '....kdk..kdk....', '....kdk..kdk....', '....kkk..kkk....'],
  ['....kddddddk....', '...kdk....kdk...', '..kdk......kk...', '..kk............'],
  ['....kddddddk....', '.....kdkkdk.....', '.....kdkkdk.....', '.....kkkkkk.....'],
  ['...kddddddddk...', '..kdk......kdk..', '..kk........kk..', '................'],
];

function px(ctx, ox, oy, rows, pal) {
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const c = pal[row[x]];
      if (c) {
        ctx.fillStyle = c;
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  });
}

function drawArt(ctx, at, rnd) {
  // rock
  let [x, y] = at(F.rock);
  const rock = (x, y) => {
    ctx.fillStyle = '#2c2f52'; ctx.fillRect(x, y, 16, 16);
    ctx.fillStyle = '#23254a';
    for (let i = 0; i < 7; i++) ctx.fillRect(x + rnd.int(0, 13), y + rnd.int(0, 14), rnd.int(2, 3), 2);
    ctx.fillStyle = '#3b3f6e';
    for (let i = 0; i < 5; i++) ctx.fillRect(x + rnd.int(0, 14), y + rnd.int(0, 14), 1, 1);
  };
  rock(x, y);
  [x, y] = at(F.rockTop);
  rock(x, y);
  ctx.fillStyle = '#2f6b63'; ctx.fillRect(x, y, 16, 4);
  ctx.fillStyle = '#4f9f8a'; ctx.fillRect(x, y, 16, 2);
  ctx.fillStyle = '#2f6b63';
  for (let i = 0; i < 16; i += 3) ctx.fillRect(x + i, y + 4, 1, rnd.int(1, 3));
  ctx.fillStyle = '#9dfbe0';
  ctx.fillRect(x + 3, y + 1, 1, 1); ctx.fillRect(x + 11, y, 1, 1);
  // one-way ledge: a carved stone shelf
  [x, y] = at(F.ledge);
  ctx.fillStyle = '#7e6fa8'; ctx.fillRect(x, y, 16, 5);
  ctx.fillStyle = '#b3a6d9'; ctx.fillRect(x, y, 16, 1);
  ctx.fillStyle = '#4b3f73'; ctx.fillRect(x, y + 4, 16, 1); ctx.fillRect(x + 5, y + 1, 1, 3); ctx.fillRect(x + 12, y + 1, 1, 3);
  // spikes: crystal shards
  [x, y] = at(F.spikes);
  for (let i = 0; i < 4; i++) {
    const sx = x + i * 4;
    for (let r = 0; r < 8; r++) {
      const w = Math.max(1, Math.round((r / 8) * 4));
      ctx.fillStyle = r < 3 ? '#ffd6ff' : '#c26bd6';
      ctx.fillRect(sx + 2 - Math.ceil(w / 2), y + 8 + r, w, 1);
    }
  }
  // glass bridge, lit
  [x, y] = at(F.bridgeOn);
  ctx.fillStyle = 'rgba(255, 224, 138, 0.85)'; ctx.fillRect(x, y, 16, 5);
  ctx.fillStyle = '#fff6d0'; ctx.fillRect(x, y, 16, 1); ctx.fillRect(x + 3, y + 2, 3, 1);
  ctx.fillStyle = '#c99a3a'; ctx.fillRect(x, y + 4, 16, 1);
  // glass bridge, unlit: a faint dotted outline
  [x, y] = at(F.bridgeOff);
  ctx.fillStyle = 'rgba(120, 140, 200, 0.55)';
  for (let i = 0; i < 16; i += 3) { ctx.fillRect(x + i, y, 1, 1); ctx.fillRect(x + i + 1, y + 4, 1, 1); }
  // crate
  [x, y] = at(F.crate);
  ctx.fillStyle = INK; ctx.fillRect(x, y, 16, 16);
  ctx.fillStyle = '#9a6b3f'; ctx.fillRect(x + 1, y + 1, 14, 14);
  ctx.fillStyle = '#c48d55'; ctx.fillRect(x + 1, y + 1, 14, 1); ctx.fillRect(x + 1, y + 1, 1, 14);
  ctx.fillStyle = '#6b4526';
  for (let i = 0; i < 12; i++) { ctx.fillRect(x + 2 + i, y + 2 + i, 2, 1); ctx.fillRect(x + 13 - i, y + 2 + i, 2, 1); }
  ctx.fillStyle = '#d9d4c0'; ctx.fillRect(x + 2, y + 2, 2, 2); ctx.fillRect(x + 12, y + 2, 2, 2); ctx.fillRect(x + 2, y + 12, 2, 2); ctx.fillRect(x + 12, y + 12, 2, 2);
  // pressure plate, up / down (drawn at the bottom of the cell)
  [x, y] = at(F.plateUp);
  ctx.fillStyle = INK; ctx.fillRect(x + 1, y + 11, 14, 5);
  ctx.fillStyle = '#8b8fb8'; ctx.fillRect(x + 2, y + 12, 12, 3);
  ctx.fillStyle = '#c9cdf0'; ctx.fillRect(x + 2, y + 12, 12, 1);
  [x, y] = at(F.plateDown);
  ctx.fillStyle = INK; ctx.fillRect(x + 1, y + 13, 14, 3);
  ctx.fillStyle = AMBER; ctx.fillRect(x + 2, y + 14, 12, 1);
  ctx.fillStyle = '#fff1c2'; ctx.fillRect(x + 6, y + 14, 4, 1);
  // door segment: iron bars with an amber rune
  [x, y] = at(F.door);
  ctx.fillStyle = '#1a1733'; ctx.fillRect(x + 1, y, 14, 16);
  ctx.fillStyle = '#5a5f92';
  for (let i = 0; i < 4; i++) ctx.fillRect(x + 2 + i * 3, y, 2, 16);
  ctx.fillStyle = '#8f95cc';
  for (let i = 0; i < 4; i++) ctx.fillRect(x + 2 + i * 3, y, 1, 16);
  ctx.fillStyle = '#3a3e66'; ctx.fillRect(x + 1, y + 7, 14, 2);
  // exit door (2 frames tall)
  [x, y] = at(F.exitTop);
  const exitPal = { k: INK, s: '#5b6a9e', S: '#8fa0d8', a: '#ffb347', A: '#ffe7a8' };
  px(ctx, x, y, [
    '................', '.....kkkkkk.....', '...kkSSSSSSkk...', '..kSssssssssSk..', '.kSsskkkkkkssSk.', '.kSskaaaaaakssk.',
    'kSskaaAAAAaakssk', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.',
    'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.',
  ], exitPal);
  [x, y] = at(F.exitBottom);
  px(ctx, x, y, [
    'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.',
    'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.', 'kSskaAAAAAAaksk.',
    'kSskaAAAAAAaksk.', 'kSskaaaaaaaaksk.', 'kSskkkkkkkkkksk.', 'kkkkkkkkkkkkkkk.',
  ], exitPal);
  // gem: a spinning violet-cyan crystal
  const gemPal = { k: INK, g: '#6ee7ff', G: '#2a9fd6', w: '#ffffff', v: '#b28cff' };
  const gems = [
    ['', '', '.....kkkkkk.....', '....kwggggGk....', '...kwgggggGGk...', '...kggggggGGk...', '....kvggggGk....', '.....kvggGk.....', '......kvGk......', '.......kk.......'],
    ['', '', '......kkkk......', '.....kwggGk.....', '.....kwggGk.....', '.....kgggGk.....', '......kvGk......', '......kvGk......', '.......kk.......', ''],
    ['', '', '.......kk.......', '.......kk.......', '......kwGk......', '......kgGk......', '......kvGk......', '.......kk.......', '.......kk.......', ''],
  ];
  gems.forEach((rows, i) => {
    const [gx, gy] = at(F.gem[i]);
    px(ctx, gx, gy + 3, rows, gemPal);
  });
  // lantern: brass frame with a flame
  [x, y] = at(F.lantern);
  px(ctx, x, y, [
    '......kkkk......', '.....k....k.....', '......kkkk......', '....kkbbbbkk....', '....kbBBBBbk....', '....kbfYYfbk....',
    '....kbYwwYbk....', '....kbYwwYbk....', '....kbfYYfbk....', '....kbBBBBbk....', '....kkbbbbkk....', '.....kkkkkk.....',
  ], { k: INK, b: '#8a5a2b', B: '#d79a4a', f: '#ff9a3c', Y: '#ffd76a', w: '#fffbe6' });
  // players: one row of 4 poses per colour
  COLOURS.forEach((col, ci) => {
    const pal = { k: INK, c: col.c, d: col.d, L: col.l, w: '#ffffff', y: '#ffd76a' };
    for (let pose = 0; pose < 4; pose++) {
      const [fx, fy] = at(F.player(ci, pose));
      px(ctx, fx, fy, LAMPLING_TOP.concat(LAMPLING_LEGS[pose]), pal);
    }
  });
}

// ------------------------------------------------------------------ shared state

let levels = null;
let art = null;
let TOTAL_GEMS = 0;

const S = {
  engine: null,
  api: null, // engine.net when this engine has it, else null
  online: false, // the current run is an online room
  play: null, // the active PlayScene
  startMsg: null, // 'lvl' / 'full' message that starts a PlayScene from the router
  playPending: false,
  lobbyMsg: '',
  toasts: [],
};

function netStatus() {
  return S.api ? S.api.status : 'unavailable';
}
function netReason() {
  return S.api ? S.api.reason : 'standalone';
}
function unavailableText(reason) {
  if (reason === 'signin') return 'Sign in to play online';
  if (reason === 'studio') return "Online play isn't available in the Studio preview";
  return "Online play isn't available here";
}
function errorText(code) {
  switch (code) {
    case 'not_found': return 'No room with that code';
    case 'full': return 'That room is full';
    case 'locked': return 'That room is closed';
    case 'invalid': return 'Room codes are 6 letters or digits';
    case 'timeout': return "The server didn't answer. Try again";
    case 'busy': return 'Still working on the last request';
    case 'server_full': return 'The server is full right now';
    case 'rate_limited': return 'Slow down a little and try again';
    case 'too_many_connections': return 'Too many open game tabs';
    case 'in_room': return 'Already in a room';
    case 'failed': return "Couldn't connect. Try again";
    case 'disconnected': return 'Connection lost';
    case 'kicked': return 'You were removed from the room';
    default: return code ? `Couldn't do that (${code})` : "Couldn't do that";
  }
}

function myId() {
  return S.online && S.api ? S.api.me : 1;
}
function amHost() {
  return !S.online || !!(S.api && S.api.isHost);
}
function hostId() {
  return S.online && S.api ? S.api.host : 1;
}
function players() {
  if (S.online && S.api && S.api.players && S.api.players.length) return S.api.players;
  return [{ peer: 1, name: 'You', isMe: true, isHost: true }];
}
function colourOf(peer) {
  const i = players().findIndex((p) => p.peer === peer);
  return Math.max(0, i) % COLOURS.length;
}
function nameOf(peer) {
  const p = players().find((q) => q.peer === peer);
  return p ? cleanName(p.name) : '?';
}
function cleanName(n) {
  const s = String(n ?? '').replace(/[^\x20-\x7e]/g, '?').trim();
  return (s || 'Player').slice(0, 12);
}
/** Send to everyone (or one peer). A no-op offline. */
function send(data, to) {
  if (!S.online || !S.api || !S.api.room) return false;
  try {
    return to === undefined ? S.api.send(data) : S.api.send(data, to);
  } catch {
    return false;
  }
}
function toast(text) {
  S.toasts.push({ text, t: 3 });
  if (S.toasts.length > 4) S.toasts.shift();
}
function unlock(engine, id) {
  if (typeof engine.platform.unlockAchievement === 'function') engine.platform.unlockAchievement(id);
}
function fmtTime(ms) {
  ms = Math.max(0, Math.round(ms));
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const t = Math.floor((ms % 1000) / 100);
  return `${m}:${String(s).padStart(2, '0')}.${t}`;
}
function num(v, def = 0) {
  return typeof v === 'number' && Number.isFinite(v) ? v : def;
}
const r1 = (v) => Math.round(v * 10) / 10;

/** A small snapshot buffer, used when the engine has no NetInterpolator (same API). */
class MiniInterpolator {
  constructor() {
    this.buf = [];
  }
  push(time, state) {
    this.buf.push({ time, state });
    if (this.buf.length > 32) this.buf.shift();
  }
  sample(rt) {
    const b = this.buf;
    if (!b.length) return null;
    if (rt <= b[0].time) return { ...b[0].state };
    for (let i = b.length - 1; i > 0; i--) {
      const a = b[i - 1];
      const c = b[i];
      if (rt >= a.time && rt <= c.time) {
        const k = c.time > a.time ? (rt - a.time) / (c.time - a.time) : 1;
        const out = { ...c.state };
        for (const key in out) if (typeof out[key] === 'number' && typeof a.state[key] === 'number') out[key] = a.state[key] + (out[key] - a.state[key]) * k;
        return out;
      }
    }
    return { ...b[b.length - 1].state };
  }
}
function makeInterp(engine) {
  const Ctor = engine.NetInterpolator;
  if (typeof Ctor === 'function') {
    try {
      const it = new Ctor();
      if (typeof it.push === 'function' && typeof it.sample === 'function') return it;
    } catch {
      /* fall back */
    }
  }
  return new MiniInterpolator();
}

function goTo(engine, scene) {
  // scene changes run on the next microtask; mark the old scene so it stops acting in this step
  const cur = engine.scenes.current;
  if (cur) cur.closed = true;
  engine.scenes.clear();
  engine.scenes.push(scene);
}

// ------------------------------------------------------------------ net router (handlers are registered once)

function installNet(engine) {
  const api = S.api;
  if (!api) return;
  api.on('message', (from, d) => {
    if (!d || typeof d !== 'object' || typeof d.t !== 'string') return;
    if (S.play) {
      S.play.onMessage(engine, from, d);
      return;
    }
    if (!api.room || from !== api.host) return;
    // 'w' too, in case the 'full' for a late joiner was missed
    if (d.t === 'lvl' || d.t === 'full' || d.t === 'w') {
      S.online = true;
      S.startMsg = d;
      if (!S.playPending) {
        S.playPending = true;
        goTo(engine, new PlayScene());
      }
    } else if (d.t === 'room' && !(engine.scenes.current instanceof RoomScene) && !(engine.scenes.current instanceof LobbyScene)) {
      goTo(engine, new RoomScene());
    }
  });
  api.on('join', (p) => {
    if (!S.online) return;
    toast(`${cleanName(p.name)} joined`);
    if (S.play) S.play.onJoin(engine, p);
  });
  api.on('leave', (p, reason) => {
    if (!S.online) return;
    toast(`${cleanName(p.name)} ${reason === 'kicked' ? 'was removed' : 'left'}`);
    if (S.play) S.play.onLeave(engine, p);
  });
  api.on('host', (peer) => {
    if (!S.online) return;
    toast(peer === api.me ? 'You are the host now' : `${nameOf(peer)} is the host now`);
    if (S.play) S.play.onHost(engine, peer);
  });
  api.on('left', (reason) => {
    if (!S.online) return;
    S.online = false;
    S.lobbyMsg = reason === 'left' ? '' : errorText(reason);
    if (!(engine.scenes.current instanceof LobbyScene)) goTo(engine, new LobbyScene());
  });
  api.on('invite', (code) => {
    const sc = engine.scenes.current;
    if (sc instanceof LobbyScene) sc.setInvite(code);
  });
}

// ------------------------------------------------------------------ background

function drawCave(engine, cam, tint) {
  const r = engine.renderer;
  r.ui(() => {
    const top = engine.Color.from('#0d0b1e');
    const bottom = engine.Color.from(tint || '#1d1838');
    const bands = 18;
    for (let i = 0; i < bands; i++) r.drawRect(0, (i * H) / bands, W, H / bands + 1, top.lerp(bottom, i / (bands - 1)));
    // far stalactites (parallax 0.2)
    const off = -(cam.x * 0.2) % 96;
    for (let i = -1; i < 7; i++) {
      const bx = off + i * 96;
      r.drawTriangle(bx, 0, bx + 26, 58 + ((i * 37) & 31), bx + 52, 0, '#17142e', 1);
      r.drawTriangle(bx + 48, H, bx + 70, H - 40 - ((i * 23) & 15), bx + 92, H, '#15122a', 1);
    }
    // drifting glow motes
    const t = engine.time;
    for (let i = 0; i < 14; i++) {
      const mx = ((i * 71 + t * (4 + (i % 3) * 3) - cam.x * 0.35) % (W + 40) + W + 40) % (W + 40) - 20;
      const my = 30 + ((i * 47) % 200) + Math.sin(t * 0.8 + i) * 6;
      r.drawRect(mx, my, 2, 2, i % 3 ? '#7cf2d0' : '#ffcf6a', { alpha: 0.25 + 0.2 * Math.sin(t * 2 + i) });
    }
  });
}

function drawLampling(engine, x, y, colour, pose, flip, alpha = 1) {
  engine.renderer.drawSprite(art.sheet, x - 3, y - 2, { frame: F.player(colour, pose), flipX: flip, alpha });
}

// ------------------------------------------------------------------ lobby

class LobbyScene {
  enter(engine) {
    S.play = null;
    S.playPending = false;
    this.t = 0;
    this.code = '';
    this.busy = '';
    this.error = S.lobbyMsg || '';
    S.lobbyMsg = '';
    this.invite = S.api && S.api.invite && !S.inviteUsed ? String(S.api.invite).toUpperCase().slice(0, 6) : '';
    this.code = this.invite;
    this.focused = false;
    this.cam = { x: 0 };
  }
  setInvite(code) {
    this.invite = String(code || '').toUpperCase().slice(0, 6);
    this.code = this.invite;
  }
  op(engine, label, fn) {
    const api = S.api;
    if (!api || this.busy) return;
    this.busy = label;
    this.error = '';
    let p;
    try {
      p = fn(api);
    } catch {
      p = Promise.resolve(null);
    }
    Promise.resolve(p).then((room) => {
      this.busy = '';
      // the host's 'full'/'lvl' may already have started the game in the same dispatch
      if (this.closed || engine.scenes.current !== this || S.playPending || S.play) {
        if (room) S.online = true;
        return;
      }
      if (room) {
        S.online = true;
        goTo(engine, new RoomScene());
      } else {
        this.error = errorText(api.lastError);
      }
    });
  }
  update(engine, dt) {
    this.t += dt;
    this.cam.x += dt * 20;
    const input = engine.input;
    if (input.actionPressed('mute') && !engine.ui.editing) engine.audio.muted = !engine.audio.muted;
    const ui = engine.ui;
    const status = netStatus();
    // after "Leave", the room stays until the server confirms; room ops wait for that
    this.leaving = !!(S.api && S.api.room);
    const canNet = status !== 'unavailable' && !this.busy && !this.leaving;
    const bx = W / 2 - 110;
    let y = 82;
    if (!this.focused) {
      this.focused = true;
      ui.focus = this.invite && canNet ? 'invite' : canNet ? 'quick' : 'offline';
    }
    if (this.invite && status !== 'unavailable') {
      if (ui.button('invite', `JOIN ${this.invite}`, bx, y, 220, 20, { disabled: !canNet, textColor: '#ffe7a8' })) {
        S.inviteUsed = true;
        this.op(engine, 'Joining', (api) => api.joinRoom(this.invite));
      }
      y += 24;
    }
    if (ui.button('quick', 'QUICK MATCH', bx, y, 220, 20, { disabled: !canNet })) this.op(engine, 'Finding a room', (api) => api.quickMatch());
    y += 24;
    if (ui.button('create', 'CREATE ROOM', bx, y, 220, 20, { disabled: !canNet })) this.op(engine, 'Creating a room', (api) => api.createRoom({ public: false }));
    y += 24;
    const typed = ui.textField('code', this.code, bx, y, 124, 20, {
      maxLength: 6,
      placeholder: 'CODE',
      allow: (c) => /[A-Za-z0-9]/.test(c),
      disabled: status === 'unavailable',
    });
    this.code = typed.toUpperCase();
    const codeOk = /^[A-HJ-NP-Z2-9]{6}$/.test(this.code);
    const enter = ui.committed('code') && (engine.input.wasPressed('Enter') || engine.input.wasPressed('NumpadEnter'));
    if (ui.button('join', 'JOIN', bx + 130, y, 90, 20, { disabled: !canNet || !codeOk }) || (enter && codeOk && canNet))
      this.op(engine, 'Joining', (api) => api.joinRoom(this.code));
    y += 24;
    if (ui.button('offline', 'PLAY OFFLINE', bx, y, 220, 20, { disabled: !!this.busy })) {
      if (S.api && S.api.room) S.api.leave();
      S.online = false;
      engine.audio.tone({ freq: 330, freqEnd: 660, duration: 0.2, type: 'triangle', volume: 0.2 });
      S.startMsg = { t: 'lvl', l: 0, tot: 0, n: 0 };
      goTo(engine, new PlayScene());
    }
    y += 24;
    if (ui.button('sound', `SOUND: ${engine.audio.muted ? 'OFF' : 'ON'}`, bx, y, 220, 20)) {
      engine.audio.muted = !engine.audio.muted;
      if (!engine.audio.muted) engine.audio.tone({ freq: 660, duration: 0.08, type: 'triangle', volume: 0.15 });
    }
    this.bottomY = y + 28;
  }
  render(engine) {
    const r = engine.renderer;
    drawCave(engine, this.cam);
    r.ui(() => {
      const bob = Math.sin(this.t * 2) * 2;
      r.drawCircle(W / 2, 40, 70, '#ffcf6a', { alpha: 0.06 + 0.02 * Math.sin(this.t * 3) });
      r.drawText('LANTERN LINK', W / 2, 30 + bob, { font: 'pixel', size: 32, align: 'center', baseline: 'middle', color: AMBER, shadow: '#3a1f0a', shadowOffset: 2 });
      r.drawText('a co-op puzzle platformer for 1-4 players', W / 2, 56, { font: 'pixel', size: 8, align: 'center', color: '#c9c3ef' });
      for (let i = 0; i < 4; i++) {
        const pose = Math.floor(this.t * 6 + i) % 2 ? 1 : 2;
        drawLampling(engine, 40 + i * 14, 236 - (i === 3 ? 14 : 0), i, i === 3 ? 0 : pose, false);
      }
      r.drawSprite(art.sheet, W - 58, 220, { frame: F.lantern });
      r.drawCircle(W - 50, 228, 22, AMBER, { alpha: 0.12 });
      const status = netStatus();
      let line;
      let colour = '#9aa3d6';
      if (this.busy) line = `${this.busy}...`;
      else if (this.leaving) line = 'Leaving the room...';
      else if (status === 'unavailable') {
        line = `${unavailableText(netReason())}. Offline play works.`;
        colour = '#ffd0a0';
      } else if (status === 'connecting') line = 'Connecting...';
      else if (status === 'online') line = `Online${S.api.rtt != null ? ` - ping ${Math.round(S.api.rtt)} ms` : ''}`;
      else if (status === 'offline') line = 'Offline. Pick an online option to reconnect.';
      else line = 'Play online with friends, or offline alone';
      const y = Math.min(this.bottomY || 230, 236);
      if (this.error) r.drawText(this.error, W / 2, y, { font: 'pixel', size: 8, align: 'center', color: '#ff8a96' });
      r.drawText(line, W / 2, y + 12, { font: 'pixel', size: 8, align: 'center', color: colour });
      const L = (id) => engine.input.actionLabel(id, 'auto') || '-';
      r.drawText(`${L('left')}${L('right')} move  ${L('jump')} jump  ${L('interact')} lantern  ${L('menu')} menu`, W / 2, 258, { font: 'pixel', size: 8, align: 'center', color: '#6f77a8' });
    });
  }
}

// ------------------------------------------------------------------ room lobby

class RoomScene {
  enter() {
    S.play = null;
    S.playPending = false;
    this.t = 0;
    this.focused = false;
  }
  update(engine, dt) {
    this.t += dt;
    const api = S.api;
    if (!api || !api.room) {
      S.online = false;
      goTo(engine, new LobbyScene());
      return;
    }
    if (engine.input.actionPressed('mute')) engine.audio.muted = !engine.audio.muted;
    const ui = engine.ui;
    const list = api.players || [];
    if (!this.focused) {
      this.focused = true;
      ui.focus = api.isHost ? 'start' : 'leave';
    }
    if (api.isHost) {
      if (ui.button('start', 'START', W / 2 - 80, 186, 160, 20, { disabled: list.length < 1 })) {
        const msg = { t: 'lvl', l: 0, tot: 0, n: 0 };
        send(msg);
        S.startMsg = msg;
        S.playPending = true;
        engine.audio.tone({ freq: 330, freqEnd: 660, duration: 0.2, type: 'triangle', volume: 0.2 });
        goTo(engine, new PlayScene());
        return;
      }
    }
    if (ui.button('leave', 'LEAVE', W / 2 - 80, 212, 160, 20)) {
      api.leave();
      S.online = false;
      goTo(engine, new LobbyScene());
    }
  }
  render(engine) {
    const r = engine.renderer;
    const api = S.api;
    drawCave(engine, { x: this.t * 20 });
    if (!api || !api.room) return;
    r.ui(() => {
      r.drawText('ROOM', W / 2, 22, { font: 'pixel', size: 8, align: 'center', color: '#9aa3d6' });
      r.drawText(api.room.code, W / 2, 40, { font: 'pixel', size: 24, align: 'center', baseline: 'middle', color: AMBER, shadow: '#3a1f0a' });
      r.drawText('Share the code (or the invite link) with friends', W / 2, 58, { font: 'pixel', size: 8, align: 'center', color: '#c9c3ef' });
      engine.ui.panel(W / 2 - 130, 70, 260, 104);
      const list = api.players || [];
      list.forEach((p, i) => {
        const y = 80 + i * 22;
        drawLampling(engine, W / 2 - 112, y + 1, i, Math.floor(this.t * 4 + i) % 2 ? 0 : 3, false);
        r.drawText(cleanName(p.name), W / 2 - 92, y + 5, { font: 'pixel', size: 8, color: COLOURS[i % 4].l });
        const tags = [p.isHost ? 'HOST' : '', p.isMe ? 'YOU' : ''].filter(Boolean).join(' / ');
        if (tags) r.drawText(tags, W / 2 + 118, y + 5, { font: 'pixel', size: 8, align: 'right', color: p.isMe ? AMBER : '#9aa3d6' });
      });
      r.drawText(`${list.length}/${api.room.maxPlayers} players`, W / 2, 166, { font: 'pixel', size: 8, align: 'center', color: '#6f77a8' });
      if (!api.isHost) r.drawText('Waiting for the host to start...', W / 2, 192, { font: 'pixel', size: 8, align: 'center', color: '#c9c3ef' });
      const ping = api.rtt != null ? `ping ${Math.round(api.rtt)} ms` : '';
      r.drawText(ping, W / 2, 246, { font: 'pixel', size: 8, align: 'center', color: '#6f77a8' });
      drawToasts(engine);
    });
  }
}

function drawToasts(engine) {
  const r = engine.renderer;
  S.toasts.forEach((t, i) => {
    const a = Math.min(1, t.t * 2);
    const w = t.text.length * 6 + 12;
    r.drawRect(W / 2 - w / 2, 24 + i * 14, w, 12, '#120f24', { alpha: 0.75 * a });
    r.drawText(t.text, W / 2, 26 + i * 14, { font: 'pixel', size: 8, align: 'center', color: '#e6dcff', alpha: a });
  });
}
function tickToasts(dt) {
  for (const t of S.toasts) t.t -= dt;
  while (S.toasts.length && S.toasts[0].t <= 0) S.toasts.shift();
}

// ------------------------------------------------------------------ play

class PlayScene {
  load(engine) {
    S.play = this;
    S.playPending = false;
    const msg = S.startMsg || { t: 'lvl', l: 0, tot: 0, n: 0 };
    S.startMsg = null;
    this.online = S.online;
    this.gemsRun = num(msg.n);
    this.total = num(msg.tot);
    this.menu = false;
    this.touchMode = false;
    this.touchLatch = { jump: false, act: false };
    this.sparkle = new engine.ParticleEmitter({ life: [0.3, 0.7], speed: [20, 80], size: [2, 3], sizeEnd: 0, color: ['#6ee7ff', '#b28cff', '#ffffff'], gravityY: 60 });
    this.embers = new engine.ParticleEmitter({ life: [0.4, 0.9], speed: [5, 25], angle: [-Math.PI * 0.8, -Math.PI * 0.2], size: [1, 2], sizeEnd: 0, color: ['#ffcf6a', '#ff9a3c'], gravityY: -30 });
    this.puff = new engine.ParticleEmitter({ life: [0.2, 0.4], speed: [10, 40], angle: [Math.PI, Math.PI * 2], size: [2, 3], sizeEnd: 0, color: ['#c9c3ef', '#8b8fb8'], gravityY: -10 });
    this.setupLevel(engine, Math.max(0, Math.min(levels.length - 1, Math.floor(num(msg.l)))), msg.t === 'full' || msg.t === 'w' ? msg : null);
  }

  exit(engine) {
    if (S.play === this) S.play = null;
    engine.camera.bounds = null;
    engine.camera.x = engine.camera.y = 0;
  }

  // ---- level construction
  setupLevel(engine, n, full) {
    const def = levels[n];
    this.level = n;
    this.def = def;
    const rows = def.rows;
    const tileRows = rows.map((row) => row.replace(/./g, (ch) => (TILE_LEGEND[ch] ? ch : '.')));
    this.map = engine.Tilemap.fromArray(tileRows, T, T, { ...TILE_LEGEND, '.': 0 }).setSolid([ROCK]).setOneWay([LEDGE, BRIDGE_ON]);
    this.map.solidBounds.left = this.map.solidBounds.right = true;
    this.world = new engine.Physics({ gravity: GRAV, tilemap: this.map });
    this.bridges = [];
    this.plates = [];
    this.doors = [];
    this.crates = [];
    this.gems = [];
    this.lan = null;
    this.exitRect = null;
    this.start = { x: 32, y: 200 };
    const doorCells = [];
    rows.forEach((row, r) => {
      for (let c = 0; c < row.length; c++) {
        const ch = row[c];
        const x = c * T;
        const y = r * T;
        if (ch === 'P') this.start = { x: x + 3, y: y + T - PH };
        else if (ch === '~') this.bridges.push({ c, r, lit: false });
        else if (ch >= '1' && ch <= '4') this.plates.push({ c, r, g: Number(ch), x: x + 2, y: y + T - 4, w: 12, h: 4, pressed: false });
        else if (ch >= 'A' && ch <= 'D') doorCells.push({ c, r, g: ch.charCodeAt(0) - 64 });
        else if (ch === 'b') this.crates.push({ sx: x, sy: y, x, y, vy: 0, pushT: 0, dir: 0, interp: makeInterp(engine), proxy: null });
        else if (ch === 'g') this.gems.push({ x: x + 8, y: y + 8, taken: false, pending: 0, phase: (c + r) * 0.7 });
        else if (ch === 'L') this.lan = { holder: 0, sx: x + 8, sy: y + T - 7, x: x + 8, y: y + T - 7 };
        else if (ch === 'X') this.exitRect = { x, y: y - T, w: T, h: T * 2 };
      }
    });
    // a vertical run of door letters in one column is one door
    doorCells.sort((a, b) => a.c - b.c || a.r - b.r);
    for (const cell of doorCells) {
      const d = this.doors.find((q) => q.c === cell.c && q.g === cell.g && q.r1 === cell.r - 1);
      if (d) d.r1 = cell.r;
      else this.doors.push({ c: cell.c, g: cell.g, r0: cell.r, r1: cell.r, open: false, slide: 0 });
    }
    for (const d of this.doors) {
      d.body = this.world.add({ x: d.c * T, y: d.r0 * T, w: T, h: (d.r1 - d.r0 + 1) * T, isStatic: true, tag: 'door' });
    }
    this.crates.forEach((cr, i) => {
      cr.proxy = this.world.add({ x: cr.x, y: cr.y, w: T, h: T, isStatic: true, tag: 'crate', data: i });
    });
    // my character
    const idx = Math.max(0, players().findIndex((p) => p.peer === myId()));
    this.spawnX = this.start.x + Math.min(idx, 3) * 12;
    this.me = this.world.add({ x: this.spawnX, y: this.start.y, w: PW, h: PH, maxSpeedY: 480, tag: 'me' });
    this.me.onCollide = (other, side) => {
      if (other && other.tag === 'crate' && (side === 'left' || side === 'right')) this.pushContact = { i: other.data, dir: side === 'right' ? 1 : -1 };
    };
    this.facing = 1;
    this.coyote = 0;
    this.jumpBuffer = 0;
    this.dead = 0;
    this.anim = 0;
    this.pushContact = null;
    this.pushCooldown = 0;
    this.lanternReq = 0;
    this.sendTick = 0;
    this.worldTick = 0;
    this.worldDirty = false;
    // remote players: peer → { interp, last, proxy, pos }
    if (this.remotes) for (const rm of this.remotes.values()) rm.proxy = null;
    this.remotes = new Map();
    // shared world
    this.time = 0;
    this.phase = 'play';
    this.clearT = 0;
    this.clearMs = 0;
    this.hintT = 5;
    this.atExit = 0;
    if (full) this.applyWorld(engine, full);
    this.cam = engine.camera;
    this.cam.zoom = 1;
    this.cam.bounds = this.map.bounds;
    this.cam.centerOn(this.me.centerX, this.me.centerY);
    this.banner = { a: 1 };
    engine.tweens.to(this.banner, { a: 0 }, 0.8, { delay: 1.6, ease: 'quadIn' });
    if (amHost()) this.worldDirty = true;
  }

  // ---- net events (called by the router before the fixed step)
  onMessage(engine, from, d) {
    if (!this.online) return;
    const fromHost = from === hostId();
    switch (d.t) {
      case 'p':
        this.onPlayerState(engine, from, d);
        break;
      case 'w':
      case 'full':
        if (!fromHost || amHost()) return;
        if (num(d.l, -1) !== this.level) this.setupLevel(engine, Math.max(0, Math.min(levels.length - 1, Math.floor(num(d.l)))), d);
        else this.applyWorld(engine, d);
        break;
      case 'lvl':
        if (!fromHost) return;
        this.total = num(d.tot, this.total);
        this.gemsRun = num(d.n, this.gemsRun);
        this.setupLevel(engine, Math.max(0, Math.min(levels.length - 1, Math.floor(num(d.l)))), null);
        break;
      case 'gem':
        if (!fromHost) return;
        this.gemTaken(engine, Math.floor(num(d.i, -1)), num(d.n, this.gemsRun));
        break;
      case 'clear':
        if (!fromHost || num(d.l, -1) !== this.level) return;
        this.levelCleared(engine, num(d.ms), num(d.tot, this.total));
        break;
      case 'done':
        if (!fromHost) return;
        this.finish(engine, num(d.tot, this.total), num(d.n, this.gemsRun));
        break;
      case 'room':
        if (fromHost) goTo(engine, new RoomScene());
        break;
      // requests to the host
      case 'grab':
        if (amHost()) this.hostGrab(from);
        break;
      case 'drop':
        if (amHost()) this.hostDrop(from, num(d.x, NaN), num(d.y, NaN), !!d.reset);
        break;
      case 'push':
        if (amHost()) this.hostPush(Math.floor(num(d.i, -1)), Math.sign(num(d.d)));
        break;
      case 'take':
        if (amHost()) this.hostTake(engine, Math.floor(num(d.i, -1)), from);
        break;
      case 'reset':
        if (amHost()) this.hostReset();
        break;
      default:
        break;
    }
  }

  onPlayerState(engine, from, d) {
    if (from === myId() || !players().some((p) => p.peer === from)) return;
    if (num(d.l, -1) !== this.level) return;
    let rm = this.remotes.get(from);
    if (!rm) {
      rm = { interp: makeInterp(engine), last: null, proxy: this.world.add({ x: 0, y: 0, w: PW, h: 4, isStatic: true, oneWay: true, tag: 'head' }), pos: null };
      rm.proxy.enabled = false;
      this.remotes.set(from, rm);
    }
    const mw = this.map.pixelWidth;
    const mh = this.map.pixelHeight;
    const st = {
      x: Math.max(-20, Math.min(mw + 20, num(d.x))),
      y: Math.max(-200, Math.min(mh + 100, num(d.y))),
      vx: num(d.vx), vy: num(d.vy), f: num(d.f, 1) < 0 ? -1 : 1, g: d.g ? 1 : 0, d: d.d ? 1 : 0,
    };
    rm.last = st;
    rm.interp.push(engine.time, st);
  }

  onJoin(engine, p) {
    // the late joiner gets the whole world from the host; it spawns at the level start
    if (amHost()) send(this.worldMsg('full'), p.peer);
  }

  onLeave(engine, p) {
    const rm = this.remotes.get(p.peer);
    if (rm) {
      if (rm.proxy) this.world.remove(rm.proxy);
      this.remotes.delete(p.peer);
    }
    // the holder left: everyone drops it where they last saw them (the host's next broadcast settles it,
    // and a host that is about to be promoted already has it right)
    if (this.lan && this.lan.holder === p.peer) {
      const pos = rm && rm.pos ? rm.pos : rm && rm.last ? rm.last : null;
      this.lan.holder = 0;
      this.restLantern(pos ? pos.x + PW / 2 : NaN, pos ? pos.y + 4 : NaN);
      this.worldDirty = true;
    }
  }

  onHost(engine, peer) {
    if (peer !== myId()) return;
    // I'm the new host: carry on from the last world state I mirrored
    for (const cr of this.crates) {
      cr.x = cr.proxy.x;
      cr.y = cr.proxy.y;
      cr.vy = 0;
      cr.pushT = 0;
    }
    if (this.lan && this.lan.holder && !players().some((p) => p.peer === this.lan.holder)) {
      this.lan.holder = 0;
      this.restLantern(NaN, NaN);
    }
    this.worldDirty = true;
  }

  // ---- world state (host → everyone)
  worldMsg(t = 'w') {
    let gm = 0;
    this.gems.forEach((g, i) => { if (g.taken) gm |= 1 << i; });
    let pm = 0;
    this.plates.forEach((p, i) => { if (p.pressed) pm |= 1 << i; });
    let dm = 0;
    this.doors.forEach((d, i) => { if (d.open) dm |= 1 << i; });
    return {
      t,
      l: this.level,
      tm: Math.round(this.time * 100) / 100,
      tot: this.total,
      n: this.gemsRun,
      gm,
      pm,
      dm,
      ph: this.phase === 'clear' ? 1 : 0,
      ct: Math.round(this.clearT * 100) / 100,
      ms: this.clearMs,
      ln: this.lan ? [this.lan.holder, r1(this.lan.x), r1(this.lan.y)] : 0,
      cr: this.crates.map((c) => [r1(c.x), r1(c.y)]),
    };
  }

  applyWorld(engine, w) {
    this.time = num(w.tm, this.time);
    this.total = num(w.tot, this.total);
    this.gemsRun = num(w.n, this.gemsRun);
    const gm = num(w.gm);
    this.gems.forEach((g, i) => { g.taken = !!(gm & (1 << i)); });
    const pm = num(w.pm);
    this.plates.forEach((p, i) => { p.pressed = !!(pm & (1 << i)); });
    const dm = num(w.dm);
    this.doors.forEach((d, i) => { d.open = !!(dm & (1 << i)); });
    if (w.ph === 1 && this.phase !== 'clear') {
      this.phase = 'clear';
      this.clearMs = num(w.ms);
    }
    if (this.phase === 'clear') this.clearT = num(w.ct, this.clearT);
    if (this.lan && Array.isArray(w.ln)) {
      this.lan.holder = Math.floor(num(w.ln[0]));
      this.lan.x = num(w.ln[1], this.lan.x);
      this.lan.y = num(w.ln[2], this.lan.y);
    }
    if (Array.isArray(w.cr)) {
      this.crates.forEach((c, i) => {
        const v = w.cr[i];
        if (!Array.isArray(v)) return;
        const st = { x: num(v[0], c.x), y: num(v[1], c.y) };
        c.x = st.x;
        c.y = st.y;
        c.interp.push(engine.time, st);
        if (w.t === 'full' && c.proxy) {
          c.proxy.x = st.x;
          c.proxy.y = st.y;
        }
      });
    }
  }

  // ---- host authority
  hostGrab(peer) {
    const lan = this.lan;
    if (!lan || lan.holder || this.phase !== 'play') return;
    const pos = this.playerBox(peer);
    if (!pos) return;
    const dx = pos.x + PW / 2 - lan.x;
    const dy = pos.y + PH / 2 - lan.y;
    if (dx * dx + dy * dy > 40 * 40) return; // lenient: positions lag a little
    lan.holder = peer;
    this.worldDirty = true;
  }
  hostDrop(peer, x, y, reset) {
    const lan = this.lan;
    if (!lan || lan.holder !== peer) return;
    lan.holder = 0;
    if (reset) this.restLantern(NaN, NaN);
    else this.restLantern(x, y);
    this.worldDirty = true;
  }
  /** Put the lantern on the ground below (x, y), or back at its spawn. */
  restLantern(x, y) {
    const lan = this.lan;
    const m = this.map;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const c = m.colAt(Math.max(1, Math.min(m.pixelWidth - 1, x)));
      for (let r = Math.max(0, m.rowAt(y)); r < m.rows; r++) {
        const id = m.get(c, r);
        if (id === ROCK || id === LEDGE || id === BRIDGE_ON || id === BRIDGE_OFF) {
          if (r * T - 7 < y - 20 && id === ROCK) break; // inside rock: fall back to spawn
          lan.x = c * T + 8;
          lan.y = r * T - 7;
          return;
        }
      }
    }
    lan.x = lan.sx;
    lan.y = lan.sy;
  }
  hostPush(i, dir) {
    const cr = this.crates[i];
    if (!cr || !dir) return;
    cr.pushT = 0.16;
    cr.dir = dir;
  }
  hostTake(engine, i, peer) {
    const g = this.gems[i];
    if (!g || g.taken) return;
    this.gemsRun++;
    send({ t: 'gem', i, n: this.gemsRun, by: peer });
    this.gemTaken(engine, i, this.gemsRun);
    this.worldDirty = true;
  }
  hostReset() {
    for (const cr of this.crates) {
      cr.x = cr.sx;
      cr.y = cr.sy;
      cr.vy = 0;
      cr.pushT = 0;
    }
    if (this.lan && !this.lan.holder) this.restLantern(NaN, NaN);
    this.worldDirty = true;
  }

  /** The box of a player as the host knows it (latest state, not interpolated). */
  playerBox(peer) {
    if (peer === myId()) return this.dead > 0 ? null : { x: this.me.x, y: this.me.y, w: PW, h: PH };
    const rm = this.remotes.get(peer);
    if (!rm || !rm.last || rm.last.d) return null;
    return { x: rm.last.x, y: rm.last.y, w: PW, h: PH };
  }
  allBoxes() {
    const out = [];
    for (const p of players()) {
      const b = this.playerBox(p.peer);
      if (b) out.push(b);
    }
    return out;
  }

  hostSimulate(engine, dt) {
    const Rect = engine.Rect;
    // crates: pushed horizontally while a push is fresh, gravity, collide with rock, closed doors, other crates
    this.crates.forEach((cr, i) => {
      if (cr.pushT > 0) cr.pushT -= dt;
      const vx = cr.pushT > 0 ? cr.dir * CRATE_SPEED : 0;
      cr.vy = Math.min(420, cr.vy + GRAV * dt);
      this.moveCrate(cr, i, vx * dt, 0);
      if (this.moveCrate(cr, i, 0, cr.vy * dt)) cr.vy = 0;
      if (cr.y > this.map.pixelHeight + 32) {
        cr.x = cr.sx;
        cr.y = cr.sy;
        cr.vy = 0;
        cr.pushT = 0;
      }
    });
    // plates
    const boxes = this.allBoxes();
    const crateBoxes = this.crates.map((c) => ({ x: c.x, y: c.y, w: T, h: T }));
    for (const p of this.plates) {
      const was = p.pressed;
      p.pressed = boxes.some((b) => Rect.intersects(p, b)) || crateBoxes.some((b) => Rect.intersects(p, b));
      if (p.pressed !== was) this.worldDirty = true;
    }
    // doors open while a plate of their group is pressed; one that is open stays open while occupied
    for (const d of this.doors) {
      const want = this.plates.some((p) => p.g === d.g && p.pressed);
      const was = d.open;
      if (want) d.open = true;
      else if (d.open) {
        const rect = d.body;
        const busy = boxes.some((b) => Rect.intersects(rect, b)) || crateBoxes.some((b) => Rect.intersects(rect, b));
        d.open = busy;
      }
      if (d.open !== was) this.worldDirty = true;
    }
    // lantern holder still here?
    if (this.lan && this.lan.holder && !players().some((p) => p.peer === this.lan.holder)) {
      this.lan.holder = 0;
      this.restLantern(NaN, NaN);
      this.worldDirty = true;
    }
    // level progress
    if (this.phase === 'play') {
      this.time += dt;
      const ex = this.exitRect;
      let at = 0;
      const all = players();
      for (const p of all) {
        const b = this.playerBox(p.peer);
        if (b && ex && b.x + PW / 2 > ex.x - 2 && b.x + PW / 2 < ex.x + T + 2 && b.y + PH > ex.y + 8 && b.y + PH <= ex.y + ex.h + 2) at++;
      }
      this.atExit = at;
      if (at >= all.length && at > 0) {
        const ms = Math.round(this.time * 1000);
        this.total += ms;
        send({ t: 'clear', l: this.level, ms, tot: this.total });
        this.levelCleared(engine, ms, this.total);
      }
    } else if (this.phase === 'clear') {
      this.clearT -= dt;
      if (this.clearT <= 0) {
        if (this.level >= levels.length - 1) {
          send({ t: 'done', tot: this.total, n: this.gemsRun });
          this.finish(engine, this.total, this.gemsRun);
        } else {
          const msg = { t: 'lvl', l: this.level + 1, tot: this.total, n: this.gemsRun };
          send(msg);
          this.setupLevel(engine, this.level + 1, null);
        }
        return;
      }
    }
    // broadcast at 10 Hz, or at once after a change
    this.worldTick++;
    if (this.online && (this.worldDirty || this.worldTick >= 6)) {
      send(this.worldMsg('w'));
      this.worldTick = 0;
      this.worldDirty = false;
    }
  }

  /** Move a crate by (dx, dy) in 1-px steps; returns true if blocked. */
  moveCrate(cr, i, dx, dy) {
    const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 2); // half-pixel steps
    if (!steps) return false;
    const sx = dx / steps;
    const sy = dy / steps;
    for (let s = 0; s < steps; s++) {
      const nx = cr.x + sx;
      const ny = cr.y + sy;
      if (this.crateBlocked(cr, i, nx, ny, cr.y)) {
        // snap flush against tile edges (walls, floors) so plates line up
        if (sx > 0) cr.x = Math.min(nx, Math.ceil(cr.x / T - 1e-6) * T);
        if (sy > 0 && !this.crateBlocked(cr, i, cr.x, Math.ceil(cr.y / T - 1e-6) * T, cr.y)) cr.y = Math.ceil(cr.y / T - 1e-6) * T;
        if (sx > 0 && this.crateBlocked(cr, i, cr.x, cr.y, cr.y)) cr.x = nx - sx;
        return true;
      }
      cr.x = nx;
      cr.y = ny;
    }
    return false;
  }
  crateBlocked(cr, i, x, y, prevY) {
    const m = this.map;
    const box = { x: x + 0.01, y: y + 0.01, w: T - 0.02, h: T - 0.02 };
    if (m.overlapsSolid(box)) return true;
    if (y > prevY) {
      // one-way tops (ledges, lit bridges) when landing from above
      const { c0, r0, c1, r1: rr1 } = m.tileRange(box);
      for (let r = r0; r <= rr1; r++)
        for (let c = c0; c <= c1; c++)
          if (m.isOneWay(c, r) && prevY + T <= r * T + 1e-6 && y + T > r * T) return true;
    }
    for (const d of this.doors) if (!d.open && overlap(box, d.body)) return true;
    for (let j = 0; j < this.crates.length; j++) {
      if (j === i) continue;
      const o = this.crates[j];
      if (overlap(box, { x: o.x, y: o.y, w: T, h: T })) return true;
    }
    return false;
  }

  levelCleared(engine, ms, total) {
    if (this.phase === 'clear') return;
    this.phase = 'clear';
    this.clearT = 2.6;
    this.clearMs = ms;
    this.total = total;
    if (this.level === 0) unlock(engine, 'first_glow');
    this.sparkle.burst(40, this.exitRect.x + 8, this.exitRect.y + 8);
    [523, 659, 784, 1047].forEach((f, i) => engine.after(i * 0.12, () => engine.audio.tone({ freq: f, duration: i === 3 ? 0.35 : 0.12, type: 'triangle', volume: 0.2 })));
  }

  finish(engine, total, gems) {
    S.startMsg = null;
    goTo(engine, new FinishScene({ total, gems, players: players().length, online: this.online }));
  }

  gemTaken(engine, i, n) {
    const g = this.gems[i];
    this.gemsRun = n;
    if (!g || g.taken) return;
    g.taken = true;
    this.sparkle.burst(12, g.x, g.y);
    engine.audio.tone({ freq: 1175, duration: 0.06, type: 'triangle', volume: 0.12 });
    engine.after(0.06, () => engine.audio.tone({ freq: 1568, duration: 0.14, type: 'triangle', volume: 0.12 }));
  }

  // ---- requests (host applies directly)
  request(engine, msg) {
    if (amHost()) {
      const me = myId();
      if (msg.t === 'grab') this.hostGrab(me);
      else if (msg.t === 'drop') this.hostDrop(me, msg.x, msg.y, !!msg.reset);
      else if (msg.t === 'push') this.hostPush(msg.i, msg.d);
      else if (msg.t === 'take') this.hostTake(engine, msg.i, me);
      else if (msg.t === 'reset') this.hostReset();
    } else {
      send(msg, hostId());
    }
  }

  // ---- positions shared by all clients
  lanternPos() {
    const lan = this.lan;
    if (!lan) return null;
    if (lan.holder && lan.holder === myId() && this.dead <= 0) return { x: this.me.centerX + this.facing * 7, y: this.me.y + 3, held: true };
    if (lan.holder) {
      const rm = this.remotes.get(lan.holder);
      if (rm && rm.pos) return { x: rm.pos.x + PW / 2 + rm.pos.f * 7, y: rm.pos.y + 3, held: true };
    }
    return { x: lan.x, y: lan.y, held: false };
  }

  updateBridges() {
    const lp = this.lanternPos();
    for (const b of this.bridges) {
      let lit = false;
      if (lp) {
        const dx = b.c * T + 8 - lp.x;
        const dy = b.r * T + 8 - lp.y;
        lit = dx * dx + dy * dy <= BRIDGE_R * BRIDGE_R;
      }
      b.lit = lit;
      this.map.set(b.c, b.r, lit ? BRIDGE_ON : BRIDGE_OFF);
    }
  }

  /** Kinematic proxies: move each to its target over this step so riders are carried. */
  updateProxies(engine, dt) {
    const rt = engine.time - INTERP_DELAY;
    const place = (body, tx, ty) => {
      if (Math.abs(tx - body.x) > 24 || Math.abs(ty - body.y) > 24) {
        body.x = tx;
        body.y = ty;
        body.vx = body.vy = 0;
      } else {
        body.vx = (tx - body.x) / dt;
        body.vy = (ty - body.y) / dt;
      }
    };
    for (const [peer, rm] of this.remotes) {
      const s = rm.interp.sample(rt);
      if (!s) continue;
      rm.pos = { x: num(s.x), y: num(s.y), vx: num(s.vx), vy: num(s.vy), f: num(s.f, 1) < 0 ? -1 : 1, g: s.g, d: s.d };
      rm.proxy.enabled = !s.d && !!players().find((p) => p.peer === peer);
      place(rm.proxy, rm.pos.x, rm.pos.y);
    }
    for (const cr of this.crates) {
      let tx = cr.x;
      let ty = cr.y;
      if (!amHost()) {
        const s = cr.interp.sample(rt);
        if (s) {
          tx = num(s.x, cr.x);
          ty = num(s.y, cr.y);
        }
      }
      place(cr.proxy, tx, ty);
    }
    for (const d of this.doors) d.body.enabled = !d.open;
  }

  // ---- controls
  readControls(engine) {
    const input = engine.input;
    let h = input.axis('horizontal');
    let jp = input.actionPressed('jump');
    let jh = input.actionDown('jump');
    let act = input.actionPressed('interact');
    if (input.touches.length) this.touchMode = true;
    if (this.touchMode) {
      let jt = false;
      let at = false;
      for (const t of input.touches) {
        if (t.released) continue;
        if (t.y < H - 90) continue;
        if (t.x < 60) h = -1;
        else if (t.x < 124) h = 1;
        else if (t.x > W - 64) jt = true;
        else if (t.x > W - 124) at = true;
      }
      if (jt) {
        jh = true;
        if (!this.touchLatch.jump) jp = true;
      }
      if (at && !this.touchLatch.act) act = true;
      this.touchLatch = { jump: jt, act: at };
    }
    if (this.menu) return { h: 0, jp: false, jh: false, act: false };
    return { h, jp, jh, act };
  }

  update(engine, dt) {
    const input = engine.input;
    tickToasts(dt);
    if (this.online && (!S.api || !S.api.room)) {
      S.online = false;
      S.lobbyMsg = S.lobbyMsg || errorText('disconnected');
      goTo(engine, new LobbyScene());
      return;
    }
    if (input.actionPressed('mute')) engine.audio.muted = !engine.audio.muted;
    if (input.actionPressed('photo') && !this.photo && typeof engine.platform.shareScreenshot === 'function') this.photo = true;
    if (input.actionPressed('menu')) this.menu = !this.menu;
    this.updateMenu(engine);
    if (this.closed) return;

    this.anim += dt;
    this.hintT -= dt;
    this.sparkle.update(dt);
    this.embers.update(dt);
    this.puff.update(dt);
    if (!amHost() && this.phase === 'play') this.time += dt;
    if (!amHost() && this.phase === 'clear') this.clearT -= dt;

    this.updateProxies(engine, dt);
    if (amHost()) {
      this.hostSimulate(engine, dt);
      if (this.closed) return;
    }
    this.updateBridges();

    const p = this.me;
    const c = this.readControls(engine);
    if (this.dead > 0) {
      this.dead -= dt;
      if (this.dead <= 0) this.respawn();
    } else if (this.phase === 'clear') {
      p.vx = engine.math.approach(p.vx, 0, 1400 * dt);
    } else {
      if (c.h !== 0) {
        p.vx = engine.math.approach(p.vx, c.h * RUN, (p.onGround ? 1200 : 800) * dt);
        this.facing = Math.sign(c.h);
      } else {
        p.vx = engine.math.approach(p.vx, 0, (p.onGround ? 1400 : 400) * dt);
      }
      this.coyote = p.onGround ? 0.08 : this.coyote - dt;
      this.jumpBuffer = c.jp ? 0.1 : this.jumpBuffer - dt;
      if (this.jumpBuffer > 0 && this.coyote > 0) {
        p.vy = -JUMP_V;
        this.jumpBuffer = 0;
        this.coyote = 0;
        this.puff.burst(5, p.centerX, p.bottom);
        engine.audio.tone({ freq: 280, freqEnd: 520, duration: 0.1, type: 'triangle', volume: 0.1 });
      }
      if (!c.jh && p.vy < -JUMP_CUT) p.vy = -JUMP_CUT;
      if (c.act) this.interact(engine);
    }
    this.pushContact = null;
    const wasAir = !p.onGround;
    const fall = p.vy;
    this.world.step(dt); // a dead player's body is disabled; the proxies still move
    if (wasAir && p.onGround && fall > 200) this.puff.burst(4, p.centerX, p.bottom);

    // pushing a crate: ask the host to slide it while we lean on it
    this.pushCooldown -= dt;
    if (this.pushContact && this.dead <= 0 && Math.sign(c.h) === this.pushContact.dir && this.pushCooldown <= 0) {
      this.request(engine, { t: 'push', i: this.pushContact.i, d: this.pushContact.dir });
      this.pushCooldown = 0.08;
    }
    if (this.dead <= 0 && this.phase === 'play') {
      this.checkGems(engine);
      this.checkHazards(engine);
    }
    const lp = this.lanternPos();
    if (lp && engine.random.chance(0.3)) this.embers.burst(1, lp.x, lp.y - 2);

    // my state at 20 Hz
    this.sendTick++;
    if (this.online && this.sendTick >= 3) {
      this.sendTick = 0;
      send({ t: 'p', l: this.level, x: r1(p.x), y: r1(p.y), vx: Math.round(p.vx), vy: Math.round(p.vy), f: this.facing, g: p.onGround ? 1 : 0, d: this.dead > 0 ? 1 : 0 });
    }
    this.cam.follow(p.centerX + this.facing * 20, p.centerY - 16, 0.12);
  }

  updateMenu(engine) {
    const ui = engine.ui;
    if (ui.button('menu-open', this.menu ? 'X' : 'II', W - 22, 4, 18, 14, { nav: false, textSize: 8 })) this.menu = !this.menu;
    if (!this.menu) {
      this.menuFocused = false;
      return;
    }
    if (!this.menuFocused) {
      this.menuFocused = true;
      ui.focus = 'm-resume';
    }
    const x = W / 2 - 80;
    if (ui.button('m-resume', 'RESUME', x, 104, 160, 20)) this.menu = false;
    if (ui.button('m-reset', 'RESET CRATES', x, 128, 160, 20, { disabled: !this.crates.length && !this.lan })) {
      this.request(engine, { t: 'reset' });
      this.menu = false;
    }
    if (ui.button('m-leave', this.online ? 'LEAVE ROOM' : 'QUIT TO TITLE', x, 152, 160, 20)) {
      if (this.online && S.api) S.api.leave();
      S.online = false;
      goTo(engine, new LobbyScene());
    }
  }

  interact(engine) {
    const lan = this.lan;
    if (!lan || this.lanternReq > engine.time) return;
    if (lan.holder === myId()) {
      const lp = this.lanternPos();
      this.request(engine, { t: 'drop', x: r1(lp.x), y: r1(this.me.bottom - 4) });
      this.lanternReq = engine.time + 0.25;
      engine.audio.tone({ freq: 440, freqEnd: 300, duration: 0.08, type: 'triangle', volume: 0.12 });
    } else if (!lan.holder) {
      const dx = this.me.centerX - lan.x;
      const dy = this.me.centerY - lan.y;
      if (dx * dx + dy * dy < 22 * 22) {
        this.request(engine, { t: 'grab' });
        this.lanternReq = engine.time + 0.25;
        engine.audio.tone({ freq: 520, freqEnd: 780, duration: 0.1, type: 'triangle', volume: 0.12 });
      }
    }
  }

  checkGems(engine) {
    const p = this.me;
    this.gems.forEach((g, i) => {
      if (g.taken || g.pending > engine.time) return;
      if (Math.abs(p.centerX - g.x) < 10 && Math.abs(p.centerY - g.y) < 12) {
        g.pending = engine.time + 1;
        this.request(engine, { t: 'take', i });
      }
    });
  }

  checkHazards(engine) {
    const p = this.me;
    const m = this.map;
    if (p.y > m.pixelHeight + 16) return this.die(engine);
    const { c0, r0, c1, r1: rr1 } = m.tileRange(p);
    for (let r = r0; r <= rr1; r++)
      for (let c = c0; c <= c1; c++)
        if (m.get(c, r) === SPIKES && overlap(p, { x: c * T + 2, y: r * T + 9, w: 12, h: 7 })) return this.die(engine);
  }

  die(engine) {
    if (this.dead > 0) return;
    this.dead = 0.9;
    this.sparkle.burst(16, this.me.centerX, Math.min(this.me.centerY, this.map.pixelHeight - 4));
    engine.camera.shake(3, 0.2);
    engine.audio.tone({ freq: 400, freqEnd: 90, duration: 0.4, type: 'triangle', volume: 0.18 });
    if (this.lan && this.lan.holder === myId()) this.request(engine, { t: 'drop', reset: 1 });
    this.me.vx = this.me.vy = 0;
    this.me.enabled = false;
  }

  respawn() {
    const p = this.me;
    p.enabled = true;
    p.x = this.spawnX;
    p.y = this.start.y;
    p.vx = p.vy = 0;
    this.cam.centerOn(p.centerX, p.centerY);
  }

  // ---- render
  render(engine) {
    const r = engine.renderer;
    const m = this.map;
    drawCave(engine, this.cam, this.def.dark.length ? '#151129' : '#231c44');

    m.draw(r, (id, x, y, col, row) => {
      let frame = F.rock;
      if (id === ROCK) frame = m.get(col, row - 1) === ROCK || row === 0 ? F.rock : F.rockTop;
      else if (id === LEDGE) frame = F.ledge;
      else if (id === SPIKES) frame = F.spikes;
      else if (id === BRIDGE_ON) frame = F.bridgeOn;
      else if (id === BRIDGE_OFF) frame = F.bridgeOff;
      r.drawSprite(art.sheet, x, y, { frame });
    });

    // exit door
    const ex = this.exitRect;
    if (ex) {
      r.drawSprite(art.sheet, ex.x, ex.y, { frame: F.exitTop });
      r.drawSprite(art.sheet, ex.x, ex.y + T, { frame: F.exitBottom });
    }
    // doors slide up into the rock when open
    for (const d of this.doors) {
      d.slide = engine.math.approach(d.slide, d.open ? 1 : 0, 1 / 60 / 0.25);
      const hgt = (d.r1 - d.r0 + 1) * T;
      const shown = Math.ceil(hgt * (1 - d.slide));
      for (let yy = 0; yy < shown; yy += T) {
        const hh = Math.min(T, shown - yy);
        r.drawSprite(art.sheet, d.c * T, d.r0 * T + yy, { frame: F.door, h: hh });
      }
      const rune = this.plates.some((p) => p.g === d.g && p.pressed);
      r.drawRect(d.c * T + 6, d.r0 * T - 3, 4, 3, rune ? AMBER : '#3a3e66');
    }
    for (const p of this.plates) {
      r.drawSprite(art.sheet, p.c * T, p.r * T, { frame: p.pressed ? F.plateDown : F.plateUp });
      r.drawText(String.fromCharCode(64 + p.g), p.c * T + 8, p.r * T + 4, { font: 'pixel', size: 8, align: 'center', color: p.pressed ? AMBER : '#5d6488', alpha: 0.8 });
    }
    for (const cr of this.crates) r.drawSprite(art.sheet, cr.proxy.x, cr.proxy.y, { frame: F.crate });
    for (const g of this.gems) {
      if (g.taken) continue;
      const fr = F.gem[Math.floor((engine.time + g.phase) * 6) % 4];
      r.drawSprite(art.sheet, g.x, g.y + Math.sin(engine.time * 3 + g.phase) * 1.5, { frame: fr, originX: 0.5, originY: 0.5 });
    }
    // lantern resting on the ground
    const lp = this.lanternPos();
    if (lp && !lp.held) r.drawSprite(art.sheet, lp.x - 8, lp.y - 8, { frame: F.lantern });

    // other players (interpolated) and me
    for (const [peer, rm] of this.remotes) {
      const s = rm.pos;
      if (!s || s.d || !players().some((q) => q.peer === peer)) continue;
      const pose = !s.g ? 3 : Math.abs(s.vx) > 10 ? (Math.floor(this.anim * 10) % 2 ? 1 : 2) : 0;
      drawLampling(engine, s.x, s.y, colourOf(peer), pose, s.f < 0);
      r.drawText(nameOf(peer), s.x + PW / 2, s.y - 9, { font: 'pixel', size: 8, align: 'center', color: COLOURS[colourOf(peer)].l, alpha: 0.85, shadow: INK });
    }
    const p = this.me;
    if (this.dead <= 0) {
      const pose = !p.onGround ? 3 : Math.abs(p.vx) > 10 ? (Math.floor(this.anim * 10) % 2 ? 1 : 2) : 0;
      drawLampling(engine, p.x, p.y, colourOf(myId()), pose, this.facing < 0);
    }
    if (lp && lp.held) r.drawSprite(art.sheet, lp.x - 8, lp.y - 6, { frame: F.lantern });
    this.sparkle.draw(r);
    this.embers.draw(r);
    this.puff.draw(r);

    this.drawDarkness(engine, lp);
    if (lp) {
      r.setBlend('additive');
      const fl = 1 + Math.sin(engine.time * 9) * 0.04 + Math.sin(engine.time * 23) * 0.02;
      r.drawCircle(lp.x, lp.y, 26 * fl, '#ffb347', { alpha: 0.18 });
      r.drawCircle(lp.x, lp.y, 10 * fl, '#fff1c2', { alpha: 0.35 });
      r.setBlend('normal');
    }
    if (ex && this.atExit > 0 && this.phase === 'play' && players().length > 1)
      r.drawText(`${this.atExit}/${players().length}`, ex.x + 8, ex.y - 10, { font: 'pixel', size: 8, align: 'center', color: AMBER, shadow: INK });

    if (!this.photo) this.renderHud(engine);
    else {
      this.photo = false;
      engine.platform.shareScreenshot({ caption: `Lantern Link - ${this.def.name}` });
    }
  }

  /** Darkness overlay: 8-px cells, darker the further they are from every light. */
  drawDarkness(engine, lp) {
    const zones = this.def.dark;
    if (!zones || !zones.length) return;
    const r = engine.renderer;
    const v = this.cam.view();
    const lights = [];
    if (lp) {
      const fl = 1 + Math.sin(engine.time * 9) * 0.03;
      lights.push({ x: lp.x, y: lp.y, r: LIGHT_R * fl });
    }
    if (this.dead <= 0) lights.push({ x: this.me.centerX, y: this.me.centerY, r: 30 });
    for (const rm of this.remotes.values()) if (rm.pos && !rm.pos.d) lights.push({ x: rm.pos.x + PW / 2, y: rm.pos.y + PH / 2, r: 30 });
    if (this.exitRect) lights.push({ x: this.exitRect.x + 8, y: this.exitRect.y + 14, r: 34 });
    for (const g of this.gems) if (!g.taken) lights.push({ x: g.x, y: g.y, r: 16 });
    for (const p of this.plates) if (p.pressed) lights.push({ x: p.x + 6, y: p.y, r: 18 });
    const C = 8;
    const x0 = Math.floor(v.x / C) * C;
    const y0 = Math.floor(v.y / C) * C;
    for (let y = y0; y < v.y + v.h; y += C) {
      for (let x = x0; x < v.x + v.w; x += C) {
        const cx = x + C / 2;
        const cy = y + C / 2;
        let inside = false;
        for (const z of zones) if (cx >= z[0] * T && cx < (z[2] + 1) * T && cy >= z[1] * T && cy < (z[3] + 1) * T) inside = true;
        if (!inside) continue;
        let light = 0;
        for (const l of lights) {
          const dx = cx - l.x;
          const dy = cy - l.y;
          const d2 = dx * dx + dy * dy;
          if (d2 >= l.r * l.r) continue;
          const k = 1 - Math.sqrt(d2) / l.r;
          light = Math.max(light, k * k * (3 - 2 * k));
        }
        const a = 0.93 * (1 - light);
        if (a > 0.02) r.drawRect(x, y, C, C, '#05040d', { alpha: a });
      }
    }
  }

  renderHud(engine) {
    const r = engine.renderer;
    const hud = { font: 'pixel', size: 8, color: '#ffffff', shadow: INK };
    r.ui(() => {
      r.drawRect(0, 0, W, 22, INK, { alpha: 0.55 });
      r.drawText(`${this.level + 1}/${levels.length} ${this.def.name.toUpperCase()}`, 6, 4, hud);
      r.drawSprite(art.sheet, W / 2 - 34, 3, { frame: F.gem[0], w: 12, h: 12 });
      r.drawText(`${this.gemsRun}/${TOTAL_GEMS}`, W / 2 - 20, 4, hud);
      const levelMs = this.phase === 'clear' ? this.clearMs : this.time * 1000;
      r.drawText(fmtTime(levelMs), W - 30, 4, { ...hud, align: 'right' });
      r.drawText(`total ${fmtTime(this.total + (this.phase === 'clear' ? 0 : this.time * 1000))}`, W - 30, 13, { ...hud, align: 'right', color: '#9aa3d6' });
      // players: colour dots, the host and the lantern carrier
      const list = players();
      list.forEach((pl, i) => {
        const x = 6 + i * 52;
        r.drawRect(x, 14, 5, 5, COLOURS[colourOf(pl.peer)].c);
        let label = pl.peer === myId() ? 'you' : nameOf(pl.peer).slice(0, 6);
        if (this.lan && this.lan.holder === pl.peer) label += '*';
        r.drawText(label, x + 7, 13, { ...hud, color: pl.isHost && this.online ? AMBER : '#c9c3ef' });
      });
      if (this.online && S.api && S.api.rtt != null) r.drawText(`${Math.round(S.api.rtt)}ms`, W - 30, 24, { ...hud, align: 'right', color: '#6f77a8' });
      if (engine.audio.muted) r.drawText('MUTED', W - 6, 258, { ...hud, align: 'right' });

      const L = (id) => engine.input.actionLabel(id, 'auto') || '-';
      let hint = '';
      const lan = this.lan;
      if (lan && !lan.holder && this.dead <= 0) {
        const dx = this.me.centerX - lan.x;
        const dy = this.me.centerY - lan.y;
        if (dx * dx + dy * dy < 22 * 22) hint = `${L('interact')} pick up the lantern`;
      } else if (lan && lan.holder === myId()) hint = this.hintT > 0 ? '' : `${L('interact')} put the lantern down`;
      if (this.hintT > 0) hint = this.def.hint;
      if (this.phase === 'play' && this.atExit > 0 && this.atExit < list.length && this.playerAtExit()) hint = 'Waiting for everyone at the door...';
      if (hint) r.drawText(hint, W / 2, 246, { ...hud, align: 'center', color: '#ffe7a8' });

      if (this.banner.a > 0)
        r.drawText(this.def.name.toUpperCase(), W / 2, 70, { font: 'pixel', size: 24, align: 'center', baseline: 'middle', color: AMBER, alpha: this.banner.a, shadow: INK });
      if (this.phase === 'clear') {
        engine.ui.panel(W / 2 - 110, 92, 220, 64);
        r.drawText('LEVEL CLEAR', W / 2, 108, { font: 'pixel', size: 16, align: 'center', baseline: 'middle', color: AMBER });
        r.drawText(`time ${fmtTime(this.clearMs)}   total ${fmtTime(this.total)}`, W / 2, 132, { ...hud, align: 'center' });
      }
      if (this.menu) {
        r.drawRect(0, 0, W, H, INK, { alpha: 0.5 });
        r.drawText('PAUSED (the room keeps playing)', W / 2, 88, { ...hud, align: 'center', color: '#c9c3ef' });
      }
      if (this.touchMode) {
        const btn = (x, y, w, label) => {
          r.drawRect(x, y, w, w, '#ffffff', { alpha: 0.14 });
          r.drawRect(x, y, w, w, '#ffffff', { outline: 2, alpha: 0.45 });
          r.drawText(label, x + w / 2, y + w / 2, { font: 'pixel', size: 16, align: 'center', baseline: 'middle', color: '#ffffff', alpha: 0.8 });
        };
        btn(6, H - 54, 48, '<');
        btn(66, H - 54, 48, '>');
        btn(W - 112, H - 54, 44, 'L');
        btn(W - 58, H - 58, 52, '^');
      }
      drawToasts(engine);
    });
  }

  playerAtExit() {
    const ex = this.exitRect;
    const p = this.me;
    return ex && p.centerX > ex.x - 2 && p.centerX < ex.x + T + 2 && p.bottom > ex.y + 8 && p.bottom <= ex.y + ex.h + 2;
  }
}

function overlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

// ------------------------------------------------------------------ finish

class FinishScene {
  constructor(o) {
    this.o = o;
  }
  enter(engine) {
    this.t = 0;
    this.focused = false;
    this.result = null;
    const o = this.o;
    const best = engine.storage.get('best', 0) || 0;
    this.newBest = !best || o.total < best;
    if (this.newBest) engine.storage.set('best', o.total);
    this.best = this.newBest ? o.total : best;
    if (o.total > 0) {
      const p = engine.platform.submitScore(Math.round(o.total));
      if (p && typeof p.then === 'function') p.then((res) => { this.result = res; });
    }
    if (o.gems >= TOTAL_GEMS) unlock(engine, 'gem_hoard');
    if (o.online && o.players >= 2) unlock(engine, 'linked');
    [392, 523, 659, 784, 1047].forEach((f, i) => engine.after(i * 0.14, () => engine.audio.tone({ freq: f, duration: 0.2, type: 'triangle', volume: 0.18 })));
  }
  update(engine, dt) {
    this.t += dt;
    tickToasts(dt);
    const ui = engine.ui;
    const online = this.o.online;
    if (online && (!S.api || !S.api.room)) {
      S.online = false;
      goTo(engine, new LobbyScene());
      return;
    }
    if (!this.focused && this.t > 0.6) {
      this.focused = true;
      ui.focus = online ? (amHost() ? 'f-room' : 'f-leave') : 'f-again';
    }
    const x = W / 2 - 80;
    if (online) {
      if (amHost() && ui.button('f-room', 'BACK TO ROOM', x, 192, 160, 20)) {
        send({ t: 'room' });
        goTo(engine, new RoomScene());
        return;
      }
      if (ui.button('f-leave', 'LEAVE ROOM', x, 218, 160, 20)) {
        S.api.leave();
        S.online = false;
        goTo(engine, new LobbyScene());
      }
    } else {
      if (ui.button('f-again', 'PLAY AGAIN', x, 192, 160, 20)) {
        S.startMsg = { t: 'lvl', l: 0, tot: 0, n: 0 };
        goTo(engine, new PlayScene());
        return;
      }
      if (ui.button('f-title', 'TITLE', x, 218, 160, 20)) goTo(engine, new LobbyScene());
    }
  }
  render(engine) {
    const r = engine.renderer;
    drawCave(engine, { x: this.t * 15 });
    const o = this.o;
    r.ui(() => {
      r.drawCircle(W / 2, 70, 90, AMBER, { alpha: 0.08 });
      r.drawText('EVERY LANTERN LIT', W / 2, 40, { font: 'pixel', size: 24, align: 'center', baseline: 'middle', color: AMBER, shadow: '#3a1f0a' });
      engine.ui.panel(W / 2 - 120, 64, 240, 112);
      const t = { font: 'pixel', size: 8, align: 'center', color: '#ffffff' };
      r.drawText('TOTAL TIME', W / 2, 76, { ...t, color: '#9aa3d6' });
      r.drawText(fmtTime(o.total), W / 2, 96, { ...t, size: 16, baseline: 'middle', color: AMBER });
      r.drawText(`gems ${o.gems}/${TOTAL_GEMS}   players ${o.players}`, W / 2, 114, t);
      r.drawText(this.newBest ? 'NEW PERSONAL BEST' : `best ${fmtTime(this.best)}`, W / 2, 130, { ...t, color: this.newBest ? '#b9e05a' : '#c9c3ef' });
      const res = this.result;
      if (res && typeof res.rank === 'number') r.drawText(`rank #${res.rank}${res.personalBest ? ' - personal best!' : ''}`, W / 2, 146, { ...t, color: '#ffe7a8' });
      if (o.online && !amHost()) r.drawText('Waiting for the host...', W / 2, 162, { ...t, color: '#c9c3ef' });
      for (let i = 0; i < Math.min(4, o.players); i++) drawLampling(engine, W / 2 - 40 + i * 22, 236 - Math.abs(Math.sin(this.t * 4 + i)) * 8, i, 3, false);
      drawToasts(engine);
    });
  }
}

// ------------------------------------------------------------------ entry

export default {
  async load(engine) {
    S.engine = engine;
    const data = await engine.assets.loadJSON('assets/levels.json');
    levels = data.levels;
    TOTAL_GEMS = levels.reduce((n, l) => n + l.rows.join('').split('g').length - 1, 0);
    const cols = 8;
    const rows = 4;
    const at = (i) => [(i % cols) * 16, Math.floor(i / cols) * 16];
    const rnd = new engine.Random(11);
    const tex = engine.assets.createTexture(cols * 16, rows * 16, (ctx) => drawArt(ctx, at, rnd));
    art = { sheet: engine.assets.spriteSheet(tex, 16, 16) };
    // a 9-slice frame drawn at load: dark glass with a warm brass border
    const panelTex = engine.assets.createTexture(12, 12, (ctx) => {
      ctx.fillStyle = '#3a1f0a'; ctx.fillRect(0, 0, 12, 12);
      ctx.fillStyle = '#c98b3c'; ctx.fillRect(1, 1, 10, 10);
      ctx.fillStyle = '#ffd78a'; ctx.fillRect(1, 1, 10, 1); ctx.fillRect(1, 1, 1, 10);
      ctx.fillStyle = '#17142e'; ctx.fillRect(3, 3, 6, 6);
      ctx.fillStyle = '#ffe7a8'; ctx.fillRect(1, 1, 1, 1); ctx.fillRect(10, 10, 1, 1);
    });
    const theme = engine.ui.theme;
    theme.panel = new engine.NineSlice(panelTex, 4);
    theme.nineSliceScale = 2;
    theme.font = 'pixel';
    theme.textSize = 8;
    Object.assign(theme, {
      buttonColor: '#2a2550', buttonHoverColor: '#4a3f86', buttonDownColor: '#17142e', buttonBorder: '#c98b3c',
      focusColor: '#ffcf6a', fieldColor: '#120f24', fieldBorder: '#c98b3c', caretColor: '#ffcf6a', placeholderColor: '#5d6488',
    });
    engine.renderer.background = '#0d0b1e';
    // engine.net exists from engine F060 on; an older engine (or a stub) means offline only
    const n = engine.net;
    S.api = n && typeof n.on === 'function' && typeof n.send === 'function' ? n : null;
    installNet(engine);
    await engine.scenes.push(new LobbyScene());
  },
};
