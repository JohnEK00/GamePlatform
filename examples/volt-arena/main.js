// Volt Arena — a top-down twin-stick arena shooter with online PvP (F060) and an offline mode with bots.
//
// Netcode (host-authoritative, docs/features/F060-online-multiplayer.md):
// * Every peer simulates its own movement locally and sends { t:'in', input, pos, aim, fire } at 20 Hz.
// * The host owns bullets, hits, health, pickups, scores and the round timer. It clamps implausible
//   positions and broadcasts a compact snapshot { t:'s', ... } at 20 Hz (with the events since the last one).
// * Remote players are drawn through NetInterpolator at engine.time - 0.1.
// * Host migration: the new host rebuilds the match from the last snapshot and carries on.
// Offline, the same Arena simulation runs locally with 1-3 bots.
//
// Art is procedural (canvas at load); text uses the built-in `pixel` font.

const W = 640;
const H = 360;
const T = 16;
const COLS = 40;
const ROWS = 21;
const TOP = 24; // HUD strip; the arena (640×336) is drawn below it
const AW = COLS * T;
const AH = ROWS * T;

// ------------------------------------------------------------------ rules
const P_R = 6; // player radius
const SPEED = 115;
const DASH_SPEED = 360;
const DASH_T = 0.14;
const DASH_CD = 1.5;
const FIRE_CD = 0.22;
const RAPID_CD = 0.1;
const BULLET_SPEED = 380;
const BULLET_LIFE = 0.9;
const DMG = 20;
const HP = 100;
const SHIELD = 60;
const RAPID_T = 7;
const PROTECT_T = 2;
const RESPAWN_T = 2.2;
const KILLS_TO_WIN = 10;
const MATCH_T = 180;
const NET_HZ = 20;
const INTERP_DELAY = 0.1;
const PICKUP_RESPAWN = { shield: 18, rapid: 20, health: 12 };

const COLORS = ['#ffd93d', '#3ddcff', '#ff4fa3', '#7dff5a', '#ff8a3d', '#b48cff', '#ffffff', '#ff5a5a'];
const BOT_NAMES = ['SPROCKET', 'OHM', 'FLUX'];

// ------------------------------------------------------------------ arena map
// One quarter (20×11, row 10 is the centre row), mirrored left-right and top-bottom.
// '#' wall, 'c' cover crate (both block players and bullets), 'S' spawn pad.
const QUARTER = [
  '####################',
  '#S..................',
  '#..........c........',
  '#..###.....c....##..',
  '#..#............#...',
  '#..#....cc....S.....',
  '#..........###......',
  '#...........#.......',
  '####........#.......',
  '#...................',
  '#.....c........cc...',
];
const MAP = (() => {
  const half = QUARTER.map((r) => r + [...r].reverse().join(''));
  return half.concat(half.slice(0, 10).reverse());
})();
const SOLID = new Uint8Array(COLS * ROWS); // 0 floor, 1 wall, 2 cover
const SPAWNS = [];
MAP.forEach((row, r) => {
  for (let c = 0; c < COLS; c++) {
    const ch = row[c];
    if (ch === '#') SOLID[r * COLS + c] = 1;
    else if (ch === 'c') SOLID[r * COLS + c] = 2;
    else if (ch === 'S') SPAWNS.push({ x: c * T + 8, y: r * T + 8 });
  }
});
const cellPt = (c, r) => ({ x: c * T + 8, y: r * T + 8 });
const PICKUP_SPOTS = [
  { kind: 'rapid', x: AW / 2, y: 10 * T + 8 },
  { kind: 'shield', ...cellPt(3, 10) },
  { kind: 'shield', ...cellPt(36, 10) },
  { kind: 'health', ...cellPt(9, 7) },
  { kind: 'health', ...cellPt(30, 7) },
  { kind: 'health', ...cellPt(9, 13) },
  { kind: 'health', ...cellPt(30, 13) },
];

function solidAt(c, r) {
  if (c < 0 || r < 0 || c >= COLS || r >= ROWS) return 1;
  return SOLID[r * COLS + c];
}
function pointSolid(x, y) {
  return solidAt(Math.floor(x / T), Math.floor(y / T)) !== 0;
}
function boxHits(x, y, r) {
  const c0 = Math.floor((x - r) / T);
  const c1 = Math.floor((x + r - 0.01) / T);
  const r0 = Math.floor((y - r) / T);
  const r1 = Math.floor((y + r - 0.01) / T);
  for (let rr = r0; rr <= r1; rr++) for (let cc = c0; cc <= c1; cc++) if (solidAt(cc, rr)) return true;
  return false;
}
/** Axis-separated movement with a shrinking step so bodies slide along walls and stop flush. */
function moveCircle(o, dx, dy) {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 3));
  const sx = dx / steps;
  const sy = dy / steps;
  let moved = 0;
  for (let i = 0; i < steps; i++) {
    for (const f of [1, 0.5, 0.25]) {
      if (!boxHits(o.x + sx * f, o.y, P_R)) {
        o.x += sx * f;
        moved += Math.abs(sx * f);
        break;
      }
    }
    for (const f of [1, 0.5, 0.25]) {
      if (!boxHits(o.x, o.y + sy * f, P_R)) {
        o.y += sy * f;
        moved += Math.abs(sy * f);
        break;
      }
    }
  }
  return moved;
}
function lineOfSight(x0, y0, x1, y1) {
  const d = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.ceil(d / 5);
  for (let i = 1; i < n; i++) {
    const f = i / n;
    if (pointSolid(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f)) return false;
  }
  return true;
}

// BFS distance fields towards a goal cell, cached (the map is static).
const flowCache = new Map();
function flowField(goal) {
  let dist = flowCache.get(goal);
  if (dist) return dist;
  dist = new Int16Array(COLS * ROWS).fill(-1);
  const q = [goal];
  dist[goal] = 0;
  for (let h = 0; h < q.length; h++) {
    const i = q[h];
    const c = i % COLS;
    const r = (i - c) / COLS;
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nc = c + dc;
      const nr = r + dr;
      if (solidAt(nc, nr)) continue;
      const n = nr * COLS + nc;
      if (dist[n] >= 0) continue;
      dist[n] = dist[i] + 1;
      q.push(n);
    }
  }
  flowCache.set(goal, dist);
  return dist;
}
/** Next waypoint (cell centre) from (x, y) towards (gx, gy), or the goal itself when close. */
function nextWaypoint(x, y, gx, gy) {
  const gc = Math.floor(gx / T);
  const gr = Math.floor(gy / T);
  const c = Math.floor(x / T);
  const r = Math.floor(y / T);
  if (solidAt(gc, gr) || (Math.abs(gc - c) <= 1 && Math.abs(gr - r) <= 1)) return { x: gx, y: gy };
  const dist = flowField(gr * COLS + gc);
  const here = dist[r * COLS + c];
  let best = here < 0 ? 1e9 : here;
  let bx = -1;
  let by = -1;
  for (let dr = -1; dr <= 1; dr++)
    for (let dc = -1; dc <= 1; dc++) {
      if (!dc && !dr) continue;
      const nc = c + dc;
      const nr = r + dr;
      if (solidAt(nc, nr)) continue;
      if (dc && dr && (solidAt(c + dc, r) || solidAt(c, r + dr))) continue; // no corner cutting
      const d = dist[nr * COLS + nc] + (dc && dr ? 0.4 : 0);
      if (dist[nr * COLS + nc] >= 0 && d < best) {
        best = d;
        bx = nc;
        by = nr;
      }
    }
  return bx < 0 ? { x: gx, y: gy } : cellPt(bx, by);
}

// ------------------------------------------------------------------ small helpers
function rngOf(seed) {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const angDiff = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const turnToward = (a, b, max) => a + clamp(angDiff(a, b), -max, max);
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const q10 = (v) => Math.round(v * 10);
const isAscii = (s) => /^[\x20-\x7e]*$/.test(s);
const short = (s, n = 12) => ([...s].length > n ? [...s].slice(0, n - 1).join('') + '.' : s);
const fmtTime = (s) => {
  const t = Math.max(0, Math.ceil(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

/** A minimal NetInterpolator stand-in for engines without engine.net (same push/sample contract). */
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
    for (let i = b.length - 1; i >= 0; i--) {
      if (b[i].time > rt) continue;
      const a = b[i];
      const n = b[i + 1];
      if (!n) return { ...a.state };
      const f = (rt - a.time) / Math.max(1e-6, n.time - a.time);
      const o = { ...n.state };
      for (const k in a.state) if (fin(a.state[k]) && fin(n.state[k])) o[k] = a.state[k] + (n.state[k] - a.state[k]) * f;
      return o;
    }
    return { ...b[b.length - 1].state };
  }
}

// ------------------------------------------------------------------ simulation (offline + host)
function newPlayer(id, o) {
  return {
    id, name: o.name, ci: o.ci, ctrl: o.ctrl, bot: o.bot || null,
    x: 0, y: 0, aim: 0, hp: HP, shield: 0, alive: false, respawnT: 0, protectT: 0, rapidT: 0,
    kills: 0, deaths: 0, streak: 0, dashT: 0, dashCD: 0, dashDX: 1, dashDY: 0, fireCD: 0, life: 0,
    in: { mx: 0, my: 0, fire: false, dash: false },
    lastRecv: 0, corr: false, dashBudget: 0, dashBudgetT: 0,
  };
}

/** Shared by the simulation and client-side prediction. Returns true when a dash starts. */
function movePlayer(p, mx, my, dash, dt) {
  let started = false;
  p.dashCD = Math.max(0, p.dashCD - dt);
  const len = Math.hypot(mx, my);
  if (len > 1) {
    mx /= len;
    my /= len;
  }
  if (dash && p.dashCD <= 0) {
    if (len > 0.2) {
      p.dashDX = mx / Math.max(len, 1e-6) * Math.min(1, len);
      p.dashDY = my / Math.max(len, 1e-6) * Math.min(1, len);
      const l2 = Math.hypot(p.dashDX, p.dashDY) || 1;
      p.dashDX /= l2;
      p.dashDY /= l2;
    } else {
      p.dashDX = Math.cos(p.aim);
      p.dashDY = Math.sin(p.aim);
    }
    p.dashT = DASH_T;
    p.dashCD = DASH_CD;
    started = true;
  }
  let vx = mx * SPEED;
  let vy = my * SPEED;
  if (p.dashT > 0) {
    p.dashT -= dt;
    vx = p.dashDX * DASH_SPEED;
    vy = p.dashDY * DASH_SPEED;
  }
  moveCircle(p, vx * dt, vy * dt);
  return started;
}

class Arena {
  constructor(seed) {
    this.rng = rngOf(seed);
    this.players = new Map();
    this.bullets = [];
    this.nextBullet = 1;
    this.pickups = PICKUP_SPOTS.map((s) => ({ ...s, t: 0 }));
    this.timeLeft = MATCH_T;
    this.state = 'play';
    this.winner = 0;
    this.reason = '';
    this.events = []; // broadcast to clients and used for local effects
    this.localFx = []; // local-only effects (wall sparks)
  }
  freeColor() {
    const used = new Set([...this.players.values()].map((p) => p.ci));
    for (let i = 0; i < COLORS.length; i++) if (!used.has(i)) return i;
    return 0;
  }
  addPlayer(id, o, spawn = true) {
    const p = newPlayer(id, o);
    this.players.set(id, p);
    if (spawn) this.spawn(p);
    return p;
  }
  removePlayer(id) {
    this.players.delete(id);
  }
  spawn(p) {
    let best = SPAWNS[0];
    let bestScore = -1;
    for (const s of SPAWNS) {
      let d = 1e9;
      for (const o of this.players.values()) if (o !== p && o.alive) d = Math.min(d, Math.hypot(o.x - s.x, o.y - s.y));
      const score = d + this.rng() * 40;
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    Object.assign(p, {
      x: best.x, y: best.y, alive: true, hp: HP, shield: 0, protectT: PROTECT_T, rapidT: 0, dashT: 0, fireCD: 0.3,
      aim: Math.atan2(AH / 2 - best.y, AW / 2 - best.x), corr: false, dashBudget: 0,
    });
    p.life++;
  }
  step(dt, now = 0) {
    if (this.state !== 'play') return;
    this.timeLeft -= dt;
    for (const pk of this.pickups) if (pk.t > 0) pk.t = Math.max(0, pk.t - dt);
    for (const p of this.players.values()) {
      p.fireCD = Math.max(0, p.fireCD - dt);
      p.rapidT = Math.max(0, p.rapidT - dt);
      p.protectT = Math.max(0, p.protectT - dt);
      if (!p.alive) {
        p.respawnT -= dt;
        if (p.respawnT <= 0) this.spawn(p);
        continue;
      }
      if (p.bot) botThink(this, p, dt);
      if (p.ctrl === 'local') {
        if (movePlayer(p, p.in.mx, p.in.my, p.in.dash, dt)) this.events.push(['d', p.id]);
        p.in.dash = false;
      } else {
        p.dashCD = Math.max(0, p.dashCD - dt);
        if (p.dashBudgetT > 0 && (p.dashBudgetT -= dt) <= 0) p.dashBudget = 0;
        if (now - p.lastRecv > 0.3) p.in.fire = false; // stale input: stop firing
      }
      if (p.in.fire && p.fireCD <= 0) this.shoot(p);
      this.checkPickups(p);
    }
    this.stepBullets(dt);
    if (this.state === 'play' && this.timeLeft <= 0) this.finish('time');
  }
  shoot(p) {
    const a = p.aim;
    const sx = p.x + Math.cos(a) * 9;
    const sy = p.y + Math.sin(a) * 9;
    p.fireCD = p.rapidT > 0 ? RAPID_CD : FIRE_CD;
    p.protectT = 0;
    if (pointSolid(sx, sy)) return;
    this.bullets.push({ id: this.nextBullet++, owner: p.id, x: sx, y: sy, vx: Math.cos(a) * BULLET_SPEED, vy: Math.sin(a) * BULLET_SPEED, life: BULLET_LIFE });
    this.events.push(['s', p.id, q10(sx), q10(sy), Math.round(a * 100)]);
  }
  stepBullets(dt) {
    const sub = 3;
    const keep = [];
    outer: for (const b of this.bullets) {
      b.life -= dt;
      if (b.life <= 0) continue;
      for (let i = 0; i < sub; i++) {
        b.x += (b.vx * dt) / sub;
        b.y += (b.vy * dt) / sub;
        if (pointSolid(b.x, b.y)) {
          this.localFx.push(['w', b.x, b.y]);
          continue outer;
        }
        for (const p of this.players.values()) {
          if (!p.alive || p.id === b.owner) continue;
          const dx = p.x - b.x;
          const dy = p.y - b.y;
          if (dx * dx + dy * dy > (P_R + 2.5) * (P_R + 2.5)) continue;
          this.hit(p, b.owner, b.x, b.y);
          continue outer;
        }
      }
      keep.push(b);
    }
    this.bullets = keep;
  }
  hit(t, ownerId, x, y) {
    if (t.protectT > 0) {
      this.events.push(['h', t.id, q10(x), q10(y), ownerId, 0]);
      return;
    }
    let d = DMG;
    if (t.shield > 0) {
      const a = Math.min(t.shield, d);
      t.shield -= a;
      d -= a;
    }
    t.hp -= d;
    this.events.push(['h', t.id, q10(x), q10(y), ownerId, DMG]);
    if (t.hp > 0) return;
    t.hp = 0;
    t.alive = false;
    t.respawnT = RESPAWN_T;
    t.deaths++;
    t.streak = 0;
    t.dashT = 0;
    t.in.fire = false;
    const k = this.players.get(ownerId);
    if (k && k !== t) {
      k.kills++;
      k.streak++;
    }
    this.events.push(['k', ownerId, t.id, q10(t.x), q10(t.y)]);
    if (k && k.kills >= KILLS_TO_WIN) this.finish('kills');
  }
  checkPickups(p) {
    this.pickups.forEach((pk, i) => {
      if (pk.t > 0 || Math.hypot(pk.x - p.x, pk.y - p.y) > 12) return;
      if (pk.kind === 'health') {
        if (p.hp >= HP) return;
        p.hp = Math.min(HP, p.hp + 50);
      } else if (pk.kind === 'shield') p.shield = SHIELD;
      else p.rapidT = RAPID_T;
      pk.t = PICKUP_RESPAWN[pk.kind];
      this.events.push(['p', i, p.id]);
    });
  }
  ranking() {
    return [...this.players.values()].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.id - b.id);
  }
  finish(reason) {
    if (this.state !== 'play') return;
    this.state = 'over';
    this.reason = reason;
    const r = this.ranking();
    this.winner = r.length && (r.length === 1 || r[0].kills !== r[1].kills || r[0].deaths !== r[1].deaths) ? r[0].id : 0;
  }
  /** Compact snapshot (numbers quantised: positions ×10, angles ×100, timers ×10). */
  snapshot(m, n, events) {
    const p = [];
    for (const pl of this.players.values()) {
      const flags = (pl.alive ? 1 : 0) | (pl.protectT > 0 ? 2 : 0) | (pl.rapidT > 0 ? 4 : 0) | (pl.dashT > 0 ? 8 : 0) | (pl.corr ? 16 : 0);
      p.push([pl.id, pl.ci, q10(pl.x), q10(pl.y), Math.round(pl.aim * 100), Math.ceil(pl.hp), Math.ceil(pl.shield), flags, pl.kills, pl.deaths,
        Math.ceil(Math.max(0, pl.respawnT) * 10), pl.life, Math.ceil(pl.rapidT * 10)]);
      pl.corr = false;
    }
    const snap = {
      t: 's', m, n, st: this.state === 'play' ? 0 : 1, tl: Math.max(0, Math.ceil(this.timeLeft * 10)), w: this.winner,
      r: this.reason, p, k: this.pickups.map((pk) => Math.ceil(pk.t)), e: events,
    };
    // Keep each snapshot well under the 4 KB relay limit: shot events are visual only, drop them first.
    while (JSON.stringify(snap).length > 3000 && snap.e.length) {
      const i = snap.e.findIndex((e) => e[0] === 's' || e[0] === 'd');
      snap.e.splice(i < 0 ? 0 : i, 1);
    }
    return snap;
  }
}

// ------------------------------------------------------------------ bots (offline)
function newBot(rng) {
  return { t: 0, seen: 0, target: 0, reaction: 0.45, jitter: 0, jitterT: 0, lastX: 0, lastY: 0, memory: 0, goal: null,
    strafe: 1, strafeT: 0, stuckT: 0, lastHp: HP, rng };
}
function botThink(arena, p, dt) {
  const b = p.bot;
  const rng = b.rng;
  b.t += dt;
  let best = null;
  let bd = 1e9;
  for (const o of arena.players.values()) {
    if (o === p || !o.alive) continue;
    const d = Math.hypot(o.x - p.x, o.y - p.y);
    if (d < 320 && d < bd && lineOfSight(p.x, p.y, o.x, o.y)) {
      best = o;
      bd = d;
    }
  }
  let goal = null;
  let mx = 0;
  let my = 0;
  if (best) {
    if (b.target !== best.id) {
      b.target = best.id;
      b.seen = 0;
      b.reaction = 0.35 + rng() * 0.3;
    }
    b.seen += dt;
    b.lastX = best.x;
    b.lastY = best.y;
    b.memory = 2.5;
    if (b.t > b.jitterT) {
      b.jitter = (rng() - 0.5) * 0.24;
      b.jitterT = b.t + 0.35 + rng() * 0.3;
    }
    const desired = Math.atan2(best.y - p.y, best.x - p.x) + b.jitter;
    p.aim = turnToward(p.aim, desired, 7 * dt);
    p.in.fire = b.seen > b.reaction && Math.abs(angDiff(p.aim, desired)) < 0.3 && best.protectT <= 0;
    if (b.t > b.strafeT) {
      b.strafe = rng() < 0.5 ? -1 : 1;
      b.strafeT = b.t + 0.8 + rng() * 1.2;
    }
    const ux = (best.x - p.x) / bd;
    const uy = (best.y - p.y) / bd;
    if (bd > 150) goal = { x: best.x, y: best.y };
    else if (bd < 70) {
      mx = -ux + -uy * b.strafe * 0.5;
      my = -uy + ux * b.strafe * 0.5;
    } else {
      mx = -uy * b.strafe;
      my = ux * b.strafe;
    }
    if (p.hp < b.lastHp && p.dashCD <= 0 && rng() < 0.35) {
      p.in.dash = true;
      if (!mx && !my) {
        mx = -uy * b.strafe;
        my = ux * b.strafe;
      }
    }
  } else {
    b.seen = 0;
    b.target = 0;
    p.in.fire = false;
    if (b.memory > 0) {
      b.memory -= dt;
      goal = { x: b.lastX, y: b.lastY };
    } else {
      const heal = p.hp < 60 && arena.pickups.find((pk) => pk.kind === 'health' && pk.t <= 0);
      if (heal) goal = { x: heal.x, y: heal.y };
      else {
        if (!b.goal || Math.hypot(b.goal.x - p.x, b.goal.y - p.y) < 10) {
          // wander: a random open cell, or a ready pickup
          const pk = arena.pickups.filter((k) => k.t <= 0 && k.kind !== 'health');
          if (pk.length && rng() < 0.4) {
            const k = pk[Math.floor(rng() * pk.length)];
            b.goal = { x: k.x, y: k.y };
          } else {
            for (let i = 0; i < 30; i++) {
              const c = 1 + Math.floor(rng() * (COLS - 2));
              const r = 1 + Math.floor(rng() * (ROWS - 2));
              if (!solidAt(c, r)) {
                b.goal = cellPt(c, r);
                break;
              }
            }
          }
        }
        goal = b.goal;
      }
    }
  }
  if (goal) {
    const wp = nextWaypoint(p.x, p.y, goal.x, goal.y);
    const dx = wp.x - p.x;
    const dy = wp.y - p.y;
    const d = Math.hypot(dx, dy);
    if (d > 2) {
      mx = dx / d;
      my = dy / d;
    }
    if (!best) p.aim = turnToward(p.aim, Math.atan2(my, mx), 6 * dt);
  }
  // unstick: if trying to move but not getting anywhere, pick a new wander goal
  if ((mx || my) && b.px !== undefined && Math.hypot(p.x - b.px, p.y - b.py) < 0.3) {
    b.stuckT += dt;
    if (b.stuckT > 0.6) {
      b.goal = null;
      b.memory = 0;
      b.stuckT = 0;
      b.strafe = -b.strafe;
    }
  } else b.stuckT = 0;
  b.px = p.x;
  b.py = p.y;
  b.lastHp = p.hp;
  p.in.mx = mx;
  p.in.my = my;
}

// ------------------------------------------------------------------ session (net routing, toasts, sfx)
const S = {
  engine: null,
  net: null,
  art: null,
  Interp: MiniInterpolator,
  match: null,
  doneMatches: new Set(),
  toasts: [],
  busy: null,
  codeText: '',
  invite: null,
  bots: 2,
  best: 0,
};

function makeNetStub() {
  return {
    status: 'unavailable', reason: 'standalone', available: false, room: null, me: null, host: null, isHost: false,
    players: [], invite: null, rtt: null, lastError: null,
    connect() {}, disconnect() {}, leave() {}, lock() {}, kick() {},
    createRoom: async () => null, joinRoom: async () => null, quickMatch: async () => null,
    send: () => false, on: () => () => {},
  };
}

function toast(text, secs = 3) {
  if (!text) return;
  const ex = S.toasts.find((t) => t.text === text);
  if (ex) ex.t = secs;
  else S.toasts.push({ text, t: secs });
  if (S.toasts.length > 3) S.toasts.shift();
}
function tickToasts(dt) {
  for (const t of S.toasts) t.t -= dt;
  S.toasts = S.toasts.filter((t) => t.t > 0);
}
function drawToasts(r) {
  S.toasts.forEach((t, i) => {
    const y = H - 40 - i * 18;
    const a = Math.min(1, t.t * 2);
    const w = Math.min(W - 20, [...t.text].length * 6 + 16);
    r.drawRect(W / 2 - w / 2, y - 7, w, 14, '#070914', { alpha: 0.85 * a });
    r.drawRect(W / 2 - w / 2, y - 7, w, 14, '#ffd93d', { outline: 1, alpha: 0.6 * a });
    textAt(r, t.text, W / 2, y, { align: 'center', color: '#ffffff', alpha: a });
  });
}

/** drawText with the pixel font for ASCII, the canvas font for anything else (player names). */
function textAt(r, s, x, y, o = {}) {
  const ascii = isAscii(s);
  r.drawText(s, x, y, { baseline: 'middle', ...o, font: ascii ? 'pixel' : 'default', size: ascii ? o.size || 8 : Math.max(10, (o.size || 8) * 1.2) });
}

const UNAVAILABLE = {
  signin: 'Sign in to play online',
  studio: "Online play isn't available in the Studio preview",
  standalone: "Online play isn't available here",
  unsupported: "Online play isn't available here",
};
const ERRORS = {
  not_found: 'No room with that code',
  full: 'That room is full',
  locked: 'That match has already started',
  timeout: "The server didn't answer. Try again",
  invalid: 'Room codes are 6 letters or digits',
  busy: 'Hang on, still working on the last request',
  rate_limited: 'Slow down a little',
  server_full: 'The servers are full. Try again soon',
  too_many_connections: 'Too many games open at once',
  failed: "Couldn't connect to the game server",
  disconnected: 'Connection lost',
  in_room: 'Already in a room',
  not_host: 'Only the host can do that',
  too_large: 'Message too large',
};
const friendly = (code) => ERRORS[code] || UNAVAILABLE[code] || (code ? `Network error: ${code}` : 'Something went wrong');

function unlock(id) {
  const p = S.engine.platform;
  if (typeof p.unlockAchievement === 'function') p.unlockAchievement(id);
}

const sfx = {
  tone(o) {
    S.engine.audio.tone(o);
  },
  shoot(mine) {
    this.tone({ freq: mine ? 920 : 700, freqEnd: 240, duration: 0.07, type: 'square', volume: mine ? 0.07 : 0.035 });
  },
  hit() {
    S.engine.audio.noise({ duration: 0.06, volume: 0.1, filterStart: 4000, filterEnd: 800 });
  },
  hurt() {
    this.tone({ freq: 220, freqEnd: 70, duration: 0.16, type: 'sawtooth', volume: 0.14 });
  },
  tick() {
    this.tone({ freq: 1500, duration: 0.03, type: 'square', volume: 0.05 });
  },
  kill() {
    S.engine.audio.noise({ duration: 0.35, volume: 0.16, filterStart: 2500, filterEnd: 120 });
    this.tone({ freq: 160, freqEnd: 40, duration: 0.35, type: 'square', volume: 0.1 });
  },
  zap() {
    this.tone({ freq: 660, duration: 0.07, type: 'square', volume: 0.12 });
    S.engine.after(0.07, () => this.tone({ freq: 1320, duration: 0.14, type: 'square', volume: 0.12 }));
  },
  pickup() {
    this.tone({ freq: 523, freqEnd: 1046, duration: 0.18, type: 'triangle', volume: 0.16 });
  },
  dash() {
    S.engine.audio.noise({ duration: 0.12, volume: 0.07, filterStart: 600, filterEnd: 3000 });
  },
  click() {
    this.tone({ freq: 880, duration: 0.05, type: 'square', volume: 0.08 });
  },
  win() {
    [523, 659, 784, 1047].forEach((f, i) => S.engine.after(i * 0.12, () => this.tone({ freq: f, duration: 0.14, type: 'square', volume: 0.14 })));
  },
};

function onNetMessage(from, d) {
  if (!d || typeof d !== 'object') return;
  const net = S.net;
  if (d.t === 's') {
    if (from !== net.host || !fin(d.m) || !Array.isArray(d.p)) return;
    const m = S.match;
    if (m && m.active && m.matchId === d.m) m.onSnapshot(d);
    else if (d.st === 0 && !S.doneMatches.has(d.m) && net.room) {
      // A new match started (or we joined one in progress): switch to it.
      if (m && m.active) m.active = false;
      const scene = new MatchScene({ mode: 'client', matchId: d.m });
      scene.onSnapshot(d);
      S.engine.scenes.replace(scene);
    }
  } else if (d.t === 'in') {
    const m = S.match;
    if (m && m.active && m.mode === 'host') m.onInput(from, d);
  }
}

function goLobby(msg) {
  if (S.match) S.match.active = false;
  S.match = null;
  if (msg) toast(msg, 4);
  S.engine.scenes.replace(new LobbyScene());
}

function wireNet(engine) {
  const net = engine.net && typeof engine.net.on === 'function' ? engine.net : makeNetStub();
  S.net = net;
  S.Interp = typeof engine.NetInterpolator === 'function' ? engine.NetInterpolator : MiniInterpolator;
  if (net.invite) S.invite = S.codeText = net.invite;
  net.on('message', (from, data) => onNetMessage(from, data));
  net.on('join', (pl) => S.match?.active && S.match.onJoin(pl));
  net.on('leave', (pl, reason) => S.match?.active && S.match.onLeave(pl, reason));
  net.on('host', (peer) => {
    if (S.match?.active && peer === net.me) S.match.becomeHost();
  });
  net.on('left', (reason) => {
    const msg = reason === 'kicked' ? 'You were removed from the room' : reason === 'left' ? '' : 'Connection lost';
    const scene = engine.scenes.current;
    if ((S.match && S.match.active && S.match.online) || (scene instanceof ScoreScene && scene.online)) goLobby(msg);
    else if (msg) toast(msg, 4);
  });
  net.on('status', (status, reason) => {
    if (status !== 'online' && S.match && S.match.active && S.match.online) goLobby(friendly(reason || 'disconnected'));
  });
  net.on('error', (code) => {
    if (code === 'rate_limited' && S.match) return; // gameplay traffic: not worth a toast every second
    toast(friendly(code));
  });
  net.on('invite', (code) => {
    S.invite = code;
    S.codeText = code;
  });
}

// ------------------------------------------------------------------ art
function drawArenaTexture(ctx, rnd) {
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++) {
      const x = c * T;
      const y = r * T;
      const s = solidAt(c, r);
      if (!s) {
        ctx.fillStyle = (c + r) % 2 ? '#0e1229' : '#0c1024';
        ctx.fillRect(x, y, T, T);
        ctx.fillStyle = '#151b3a';
        ctx.fillRect(x, y, T, 1);
        ctx.fillRect(x, y, 1, T);
        if (rnd() < 0.25) {
          ctx.fillStyle = '#1b2350';
          ctx.fillRect(x + 2 + Math.floor(rnd() * 11), y + 2 + Math.floor(rnd() * 11), 2, 1);
        }
        // shadows cast by walls above / to the left
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        if (solidAt(c, r - 1)) ctx.fillRect(x, y, T, 4);
        if (solidAt(c - 1, r)) ctx.fillRect(x, y, 3, T);
      }
    }
  // conduit lines on the floor
  ctx.fillStyle = 'rgba(61,220,255,0.10)';
  ctx.fillRect(0, 10 * T + 7, AW, 2);
  ctx.fillRect(AW / 2 - 1, 0, 2, AH);
  // spawn pads
  for (const s of SPAWNS) {
    ctx.strokeStyle = 'rgba(61,220,255,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(s.x, s.y, 9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(61,220,255,0.12)';
    ctx.beginPath();
    ctx.arc(s.x, s.y, 6, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++) {
      const s = solidAt(c, r);
      if (!s) continue;
      const x = c * T;
      const y = r * T;
      if (s === 1) {
        ctx.fillStyle = '#232a52';
        ctx.fillRect(x, y, T, T);
        ctx.fillStyle = '#2c3566';
        ctx.fillRect(x + 1, y + 1, T - 2, T - 4);
        ctx.fillStyle = '#3b4685';
        if ((c * 7 + r * 3) % 5 === 0) ctx.fillRect(x + 4, y + 5, 8, 2);
        // bright rim where the wall meets the floor
        ctx.fillStyle = '#5d6bc4';
        if (!solidAt(c, r - 1)) ctx.fillRect(x, y, T, 1);
        if (!solidAt(c - 1, r)) ctx.fillRect(x, y, 1, T);
        if (!solidAt(c + 1, r)) ctx.fillRect(x + T - 1, y, 1, T);
        ctx.fillStyle = '#151a36';
        if (!solidAt(c, r + 1)) ctx.fillRect(x, y + T - 2, T, 2);
      } else {
        // cover crate: a charged battery block
        ctx.fillStyle = '#1a1530';
        ctx.fillRect(x, y, T, T);
        ctx.fillStyle = '#3a2f5e';
        ctx.fillRect(x + 1, y + 1, T - 2, T - 3);
        ctx.fillStyle = '#ffd93d';
        for (let i = 0; i < 4; i++) ctx.fillRect(x + 2 + i * 3, y + 3 + ((i % 2) * 2), 2, 2);
        ctx.fillStyle = '#7d6bc4';
        ctx.fillRect(x + 1, y + 1, T - 2, 1);
        ctx.fillStyle = '#ffd93d';
        ctx.fillRect(x + 6, y + 9, 4, 4);
        ctx.fillStyle = '#1a1530';
        ctx.fillRect(x + 7, y + 10, 2, 2);
      }
    }
}

const FR = { body: 0, gun: 1, shield: 2, rapid: 3, health: 4 };
function drawSheet(ctx) {
  const circle = (cx, cy, r, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  };
  // body (white base, tinted per player; faces +x)
  circle(8, 8, 7, '#6b7080');
  circle(8, 8, 5.6, '#ffffff');
  circle(7, 8, 3, '#d7dae6');
  ctx.fillStyle = '#20243a';
  ctx.fillRect(10, 5, 3, 6); // visor
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(11, 6, 1, 2);
  // gun
  ctx.fillStyle = '#8a90a6';
  ctx.fillRect(16 + 8, 6, 8, 4);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(16 + 9, 7, 6, 2);
  // shield pickup: hexagon ring
  const hex = (ox, color, r) => {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
      const px = ox + 8 + Math.cos(a) * r;
      const py = 8 + Math.sin(a) * r;
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };
  hex(32, '#0b3b52', 7.5);
  hex(32, '#3ddcff', 6);
  hex(32, '#0b3b52', 4);
  hex(32, '#a8f0ff', 2);
  // rapid fire pickup: lightning bolt
  circle(48 + 8, 8, 7.5, '#3a2a05');
  circle(48 + 8, 8, 6.5, '#5a4310');
  ctx.fillStyle = '#ffd93d';
  ctx.beginPath();
  ctx.moveTo(48 + 9, 2);
  ctx.lineTo(48 + 4, 9);
  ctx.lineTo(48 + 8, 9);
  ctx.lineTo(48 + 7, 14);
  ctx.lineTo(48 + 12, 7);
  ctx.lineTo(48 + 8, 7);
  ctx.closePath();
  ctx.fill();
  // health pickup: plus
  circle(64 + 8, 8, 7.5, '#0d3312');
  circle(64 + 8, 8, 6.5, '#164d1d');
  ctx.fillStyle = '#7dff5a';
  ctx.fillRect(64 + 6, 3, 4, 10);
  ctx.fillRect(64 + 3, 6, 10, 4);
  ctx.fillStyle = '#d8ffcf';
  ctx.fillRect(64 + 7, 4, 2, 3);
}

// ------------------------------------------------------------------ lobby
class LobbyScene {
  constructor() {
    this.t = 0;
    this.focused = false;
  }
  enter(engine) {
    engine.camera.x = 0;
    engine.camera.y = 0;
  }
  op(label, fn) {
    if (S.busy) return;
    S.busy = label;
    sfx.click();
    Promise.resolve()
      .then(fn)
      .then((room) => {
        S.busy = null;
        if (!room) toast(friendly(S.net.lastError || 'failed'), 4);
      })
      .catch(() => {
        S.busy = null;
        toast(friendly('failed'), 4);
      });
  }
  update(engine, dt) {
    this.t += dt;
    tickToasts(dt);
    const input = engine.input;
    const ui = engine.ui;
    const net = S.net;
    if (input.actionPressed('mute') && !ui.editing) engine.audio.muted = !engine.audio.muted;
    const bx = W / 2 - 100;
    if (!net.room) {
      const online = net.status !== 'unavailable';
      const dis = !online || !!S.busy;
      if (!this.focused) {
        this.focused = true;
        ui.focus = online ? 'quick' : 'offline';
      }
      let y = 108;
      if (ui.button('quick', 'QUICK MATCH', bx, y, 200, 24, { disabled: dis })) this.op('FINDING A MATCH...', () => net.quickMatch());
      y += 30;
      if (ui.button('create', 'CREATE ROOM', bx, y, 200, 24, { disabled: dis })) this.op('CREATING A ROOM...', () => net.createRoom({ public: false }));
      y += 30;
      S.codeText = ui.textField('code', S.codeText, bx, y, 110, 24, {
        maxLength: 6, placeholder: 'CODE', disabled: dis, allow: (c) => /[A-Za-z0-9]/.test(c),
      }).toUpperCase();
      const code = S.codeText.trim();
      const join = () => this.op('JOINING...', () => net.joinRoom(code));
      if (ui.button('join', 'JOIN', bx + 116, y, 84, 24, { disabled: dis || code.length !== 6 })) join();
      if (ui.committed('code') && code.length === 6 && !dis) join();
      y += 30;
      if (S.invite && online) {
        if (ui.button('invite', `JOIN ${S.invite}`, bx, y, 200, 24, { disabled: dis })) {
          S.codeText = S.invite;
          this.op('JOINING...', () => net.joinRoom(S.invite));
        }
        y += 30;
      }
      if (ui.button('offline', 'PLAY OFFLINE', bx, y, 200, 24, { disabled: !!S.busy })) {
        sfx.click();
        S.match = null;
        engine.scenes.replace(new MatchScene({ mode: 'offline', bots: S.bots }));
      }
      y += 30;
      if (ui.button('bots', `BOTS: ${S.bots}`, bx, y, 97, 24)) {
        S.bots = (S.bots % 3) + 1;
        engine.storage.set('bots', S.bots);
        sfx.click();
      }
      if (ui.button('sound', `SOUND: ${engine.audio.muted ? 'OFF' : 'ON'}`, bx + 103, y, 97, 24)) {
        engine.audio.muted = !engine.audio.muted;
        engine.storage.set('muted', engine.audio.muted);
        if (!engine.audio.muted) sfx.click();
      }
    } else {
      const room = net.room;
      const players = net.players;
      players.forEach((p, i) => {
        if (net.isHost && !p.isMe && ui.button(`kick${p.peer}`, 'KICK', W / 2 + 96, 150 + i * 22 - 7, 48, 16, { textSize: 8 })) net.kick(p.peer);
      });
      const by = 150 + Math.max(2, players.length) * 22 + 16;
      if (net.isHost) {
        if (!this.focused) {
          this.focused = true;
          ui.focus = 'start';
        }
        if (ui.button('start', 'START MATCH', bx, by, 200, 24, { disabled: players.length < 2 })) {
          sfx.click();
          engine.scenes.replace(new MatchScene({ mode: 'host' }));
        }
      }
      if (ui.button('leave', 'LEAVE ROOM', bx, by + 30, 200, 24)) {
        sfx.click();
        net.leave();
      }
      this.roomCode = room.code;
    }
  }
  render(engine) {
    const r = engine.renderer;
    const net = S.net;
    r.ui(() => {
      r.drawSprite(S.art.arena, 0, TOP, { alpha: 0.3 });
      r.drawRect(0, 0, W, H, '#05060f', { alpha: 0.55 });
      const glow = 0.5 + Math.sin(this.t * 3) * 0.2;
      r.drawText('VOLT ARENA', W / 2 + 2, 38 + 2, { font: 'pixel', size: 40, align: 'center', baseline: 'middle', color: '#3ddcff', alpha: glow });
      r.drawText('VOLT ARENA', W / 2, 38, { font: 'pixel', size: 40, align: 'center', baseline: 'middle', color: '#ffd93d' });
      r.drawText('ONLINE ARENA SHOOTER  -  2 TO 4 PLAYERS', W / 2, 66, { font: 'pixel', size: 8, align: 'center', baseline: 'middle', color: '#c0cbdc' });
      // status line
      let status;
      let color = '#c0cbdc';
      if (S.busy) {
        status = S.busy;
        color = '#ffd93d';
      } else if (net.status === 'unavailable') {
        status = UNAVAILABLE[net.reason] || "Online play isn't available here";
        color = '#ff8a3d';
      } else if (net.status === 'connecting') status = 'Connecting...';
      else if (net.status === 'online') status = `Online${fin(net.rtt) ? ` - ${Math.round(net.rtt)} ms` : ''}`;
      else if (net.status === 'offline') {
        status = `Offline: ${friendly(net.reason || 'disconnected')}. Pick an option to retry`;
        color = '#ff8a3d';
      } else status = 'Online play ready';
      textAt(r, status, W / 2, 86, { align: 'center', color });
      if (!net.room) {
        if (S.best > 0) textAt(r, `BEST: ${S.best} ELIMINATIONS IN A MATCH`, W / 2, H - 58, { align: 'center', color: '#ffd93d' });
      } else this.renderRoom(engine, r);
      const L = (id) => engine.input.actionLabel(id, 'auto') || '-';
      const pad = engine.input.lastDevice === 'gamepad';
      textAt(r, `${pad ? 'L-STICK' : 'WASD'} MOVE  ${pad ? 'R-STICK' : 'MOUSE'} AIM  ${L('fire')} FIRE  ${L('dash')} DASH`, W / 2, H - 12, { align: 'center', color: '#7d86b0' });
      drawToasts(r);
    });
  }
  renderRoom(engine, r) {
    const net = S.net;
    const room = net.room;
    textAt(r, `ROOM ${room.code}`, W / 2, 110, { align: 'center', size: 24, color: '#ffffff' });
    textAt(r, room.public ? 'PUBLIC ROOM (QUICK MATCH)' : 'PRIVATE ROOM - SHARE THE CODE OR INVITE LINK', W / 2, 130, { align: 'center', color: '#7d86b0' });
    const players = net.players;
    const px = W / 2 - 150;
    engine.ui.panel(px, 138, 300, Math.max(2, players.length) * 22 + 8);
    players.forEach((p, i) => {
      const y = 150 + i * 22;
      r.drawRect(px + 10, y - 5, 10, 10, COLORS[i % COLORS.length]);
      const tags = `${p.isHost ? ' (HOST)' : ''}${p.isMe ? ' (YOU)' : ''}`;
      textAt(r, short(p.name || `PLAYER ${p.peer}`, 16), px + 28, y, { color: p.isMe ? '#ffd93d' : '#ffffff' });
      textAt(r, tags, px + 28 + 16 * 6 + 8, y, { color: '#7d86b0' });
    });
    const by = 150 + Math.max(2, players.length) * 22 + 16;
    const need = players.length < 2;
    if (!net.isHost) textAt(r, 'WAITING FOR THE HOST TO START...', W / 2, by + 12, { align: 'center', color: '#c0cbdc' });
    textAt(r, `${players.length}/${room.maxPlayers} PLAYERS${need ? ' - NEED AT LEAST 2' : ''}${room.locked ? ' - LOCKED' : ''}`, W / 2, by + 66, { align: 'center', color: need ? '#ff8a3d' : '#7dff5a' });
  }
}

// ------------------------------------------------------------------ match
class MatchScene {
  /** opts: { mode: 'offline' | 'host' | 'client', bots?, matchId? } */
  constructor(opts) {
    const engine = S.engine;
    const net = S.net;
    this.mode = opts.mode;
    this.online = this.mode !== 'offline';
    this.active = true;
    this.t = 0;
    this.seq = 0;
    this.sendT = 0;
    this.outbox = [];
    this.interps = new Map();
    this.vbullets = [];
    this.feed = [];
    this.menu = false;
    this.banner = 2.5;
    this.hurtFlash = 0;
    this.myKills = 0;
    this.myStreak = 0;
    this.ctl = { aimSrc: 'move', lastMouse: { x: -1, y: -1 }, aim: 0 };
    this.pending = { fire: false, dash: false };
    this.me = { x: AW / 2, y: AH / 2, aim: 0, dashT: 0, dashCD: 0, dashDX: 1, dashDY: 0, fireCD: 0, life: -1 };
    this.mirror = null;
    this.sparks = new engine.ParticleEmitter({ life: [0.15, 0.4], speed: [40, 160], size: [2, 3], sizeEnd: 0, color: ['#ffffff', '#ffd93d'], drag: 2, blend: 'additive' });
    this.boom = new engine.ParticleEmitter({ life: [0.3, 0.8], speed: [30, 200], size: [3, 6], sizeEnd: 0, color: ['#ffffff'], drag: 3, blend: 'additive' });
    this.trail = new engine.ParticleEmitter({ life: [0.15, 0.3], speed: [0, 15], size: [4, 6], sizeEnd: 0, color: ['#ffffff'], blend: 'additive' });
    if (this.mode === 'offline') {
      this.matchId = 0;
      this.myId = 1;
      this.arena = new Arena((Math.random() * 1e9) | 0);
      this.arena.addPlayer(1, { name: 'YOU', ci: 0, ctrl: 'local' });
      const n = clamp(opts.bots | 0 || 2, 1, 3);
      for (let i = 0; i < n; i++) this.arena.addPlayer(2 + i, { name: BOT_NAMES[i], ci: 1 + i, ctrl: 'local', bot: newBot(rngOf(((Math.random() * 1e9) | 0) + i)) });
    } else if (this.mode === 'host') {
      this.matchId = 1 + ((Math.random() * 1e9) | 0);
      this.myId = net.me;
      this.arena = new Arena(this.matchId);
      net.players.forEach((p, i) => {
        const pl = this.arena.addPlayer(p.peer, { name: p.name, ci: i % COLORS.length, ctrl: p.isMe ? 'local' : 'remote' });
        pl.lastRecv = engine.time;
      });
      net.lock(true);
    } else {
      this.matchId = opts.matchId;
      this.myId = net.me;
    }
    S.match = this;
  }
  enter(engine) {
    engine.camera.bounds = null;
    engine.camera.zoom = 1;
    engine.camera.x = 0;
    engine.camera.y = -TOP;
  }
  exit(engine) {
    engine.camera.x = 0;
    engine.camera.y = 0;
  }

  nameOf(id) {
    if (this.arena) {
      const p = this.arena.players.get(id);
      if (p) return p.name;
    }
    const np = S.net.players.find((p) => p.peer === id);
    if (np) return np.name;
    return id === this.myId ? 'YOU' : `PLAYER ${id}`;
  }

  // ---- input
  readControls(engine, px, py) {
    const input = engine.input;
    const c = this.ctl;
    const touch = input.lastDevice === 'touch';
    let mx = input.axis('horizontal');
    let my = input.axis('vertical');
    let fire = input.actionDown('fire');
    let dash = input.actionPressed('dash');
    let aim = null;
    const m = input.mouse;
    if (!touch && (m.x !== c.lastMouse.x || m.y !== c.lastMouse.y || m.pressed)) {
      c.aimSrc = 'mouse';
      c.lastMouse = { x: m.x, y: m.y };
    }
    const pad = input.gamepad(0);
    if (pad && pad.connected && Math.hypot(pad.rightX, pad.rightY) > 0.35) {
      c.aimSrc = 'stick';
      aim = Math.atan2(pad.rightY, pad.rightX);
    }
    if (touch) {
      c.aimSrc = 'touch';
      fire = false;
      dash = false;
      for (const t of input.touches) {
        if (t.released || t.startY < TOP + 16) continue;
        if (Math.hypot(t.startX - (W - 44), t.startY - (H - 44)) < 26) {
          if (t.pressed) dash = true;
        } else if (t.startX < W / 2) {
          const dx = t.x - t.startX;
          const dy = t.y - t.startY;
          const l = Math.hypot(dx, dy);
          if (l > 4) {
            mx = dx / Math.max(l, 32);
            my = dy / Math.max(l, 32);
          }
        } else {
          const dx = t.x - t.startX;
          const dy = t.y - t.startY;
          if (Math.hypot(dx, dy) > 6) aim = Math.atan2(dy, dx);
          fire = true;
        }
      }
      c.stick = input.touches.filter((t) => !t.released && t.startX < W / 2 && t.startY >= TOP + 16)[0] || null;
      c.aimTouch = input.touches.filter((t) => !t.released && t.startX >= W / 2 && t.startY >= TOP + 16 && Math.hypot(t.startX - (W - 44), t.startY - (H - 44)) >= 26)[0] || null;
    }
    if (c.aimSrc === 'mouse') {
      const w = engine.camera.screenToWorld(m.x, m.y);
      c.cross = w;
      if (Math.hypot(w.x - px, w.y - py) > 3) aim = Math.atan2(w.y - py, w.x - px);
    } else if (c.aimSrc === 'move' && (Math.abs(mx) > 0.2 || Math.abs(my) > 0.2)) aim = Math.atan2(my, mx);
    return { mx, my, fire, dash, aim };
  }

  // ---- update
  update(engine, dt) {
    this.t += dt;
    this.banner -= dt;
    this.hurtFlash = Math.max(0, this.hurtFlash - dt);
    tickToasts(dt);
    const input = engine.input;
    if (input.actionPressed('mute')) engine.audio.muted = !engine.audio.muted;
    if (input.actionPressed('photo') && typeof engine.platform.shareScreenshot === 'function') this.photo = true;
    if (input.actionPressed('menu') || input.wasPressed('Escape')) this.menu = !this.menu;
    if (input.lastDevice === 'touch' && !this.menu && engine.ui.button('menubtn', 'II', W - 26, 2, 22, 20, { nav: false })) this.menu = true;
    if (!this.menu) this.menuFocused = false;
    else if (this.updateMenu(engine)) return;
    if (!this.active) return;
    this.sparks.update(dt);
    this.boom.update(dt);
    this.trail.update(dt);
    for (const f of this.feed) f.t -= dt;
    this.feed = this.feed.filter((f) => f.t > 0);

    if (this.mode === 'client') return this.updateClient(engine, dt);
    const arena = this.arena;
    if (this.mode === 'offline' && this.menu) return; // offline pauses behind the menu
    const p = arena.players.get(this.myId);
    if (p) {
      const c = this.menu ? { mx: 0, my: 0, fire: false, dash: false, aim: null } : this.readControls(engine, p.x, p.y);
      p.in.mx = c.mx;
      p.in.my = c.my;
      p.in.fire = c.fire && p.alive;
      p.in.dash = c.dash && p.alive;
      if (c.aim !== null && p.alive) p.aim = c.aim;
    }
    arena.step(dt, engine.time);
    this.drainArena();
    if (this.mode === 'host') {
      this.sendT -= dt;
      if (this.sendT <= 0 || arena.state !== 'play') {
        this.sendT = Math.max(0, this.sendT + 1 / NET_HZ);
        S.net.send(arena.snapshot(this.matchId, ++this.seq, this.outbox));
        this.outbox = [];
      }
    }
    if (arena.state !== 'play') this.endMatch();
  }

  updateMenu(engine) {
    const ui = engine.ui;
    const bx = W / 2 - 90;
    if (!this.menuFocused) {
      this.menuFocused = true;
      ui.focus = 'resume';
    }
    if (ui.button('resume', 'RESUME', bx, 150, 180, 24)) this.menu = false;
    if (ui.button('msound', `SOUND: ${engine.audio.muted ? 'OFF' : 'ON'}`, bx, 180, 180, 24)) engine.audio.muted = !engine.audio.muted;
    if (ui.button('quit', this.online ? 'LEAVE MATCH' : 'QUIT TO MENU', bx, 210, 180, 24)) {
      this.active = false;
      S.match = null;
      if (this.online) S.net.leave();
      goLobby('');
      return true;
    }
    return false;
  }

  drainArena() {
    const a = this.arena;
    for (const e of a.events) {
      this.fx(e);
      if (this.mode === 'host') this.outbox.push(e);
    }
    a.events = [];
    for (const w of a.localFx) this.wallSpark(w[1], w[2]);
    a.localFx = [];
  }

  updateClient(engine, dt) {
    const net = S.net;
    const mp = this.mirror && this.mirror.players.get(this.myId);
    const me = this.me;
    const c = this.menu ? { mx: 0, my: 0, fire: false, dash: false, aim: null } : this.readControls(engine, me.x, me.y);
    me.fireCD = Math.max(0, me.fireCD - dt);
    let dashFlag = false;
    if (mp && mp.alive && this.mirror.st === 0 && me.life === mp.life) {
      if (c.aim !== null) me.aim = c.aim;
      if (movePlayer(me, c.mx, c.my, c.dash, dt)) {
        dashFlag = true;
        sfx.dash();
        this.trail.burst(6, me.x, me.y);
      }
      // predicted shots (visual only; the host decides hits)
      if (c.fire && me.fireCD <= 0) {
        me.fireCD = mp.rapidT > 0 ? RAPID_CD : FIRE_CD;
        const sx = me.x + Math.cos(me.aim) * 9;
        const sy = me.y + Math.sin(me.aim) * 9;
        if (!pointSolid(sx, sy)) this.spawnVisualBullet(this.myId, sx, sy, me.aim);
        sfx.shoot(true);
      }
    } else me.dashCD = Math.max(0, me.dashCD - dt);
    this.pending.fire = this.pending.fire || c.fire;
    this.pending.dash = this.pending.dash || dashFlag;
    this.sendT -= dt;
    if (this.sendT <= 0) {
      this.sendT = Math.max(0, this.sendT + 1 / NET_HZ);
      net.send({
        t: 'in', n: ++this.seq,
        input: [Math.round(clamp(c.mx, -1, 1) * 100) / 100, Math.round(clamp(c.my, -1, 1) * 100) / 100, this.pending.dash ? 1 : 0],
        pos: [q10(me.x), q10(me.y)], aim: Math.round(me.aim * 100) / 100, fire: this.pending.fire ? 1 : 0, l: me.life,
      });
      this.pending.fire = false;
      this.pending.dash = false;
    }
    this.stepVisualBullets(dt);
  }

  spawnVisualBullet(owner, x, y, a) {
    this.vbullets.push({ owner, x, y, vx: Math.cos(a) * BULLET_SPEED, vy: Math.sin(a) * BULLET_SPEED, life: BULLET_LIFE });
  }
  stepVisualBullets(dt) {
    const keep = [];
    for (const b of this.vbullets) {
      b.life -= dt;
      if (b.life <= 0) continue;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (pointSolid(b.x, b.y)) {
        this.wallSpark(b.x, b.y);
        continue;
      }
      keep.push(b);
    }
    this.vbullets = keep;
  }
  wallSpark(x, y) {
    this.sparks.config.color = ['#ffffff', '#9fb4ff'];
    this.sparks.burst(4, x, y);
  }

  // ---- net: host side
  onInput(from, d) {
    const p = this.arena.players.get(from);
    if (!p || p.ctrl !== 'remote') return;
    const now = S.engine.time;
    const inp = Array.isArray(d.input) ? d.input : [];
    p.in.mx = clamp(fin(inp[0]) ? inp[0] : 0, -1, 1);
    p.in.my = clamp(fin(inp[1]) ? inp[1] : 0, -1, 1);
    if (fin(d.aim)) p.aim = d.aim;
    p.in.fire = !!d.fire && p.alive;
    const el = clamp(now - p.lastRecv, 1 / 60, 0.5);
    p.lastRecv = now;
    if (!p.alive || d.l !== p.life || !Array.isArray(d.pos) || !fin(d.pos[0]) || !fin(d.pos[1])) return;
    if (inp[2] === 1 && p.dashCD <= 0.3) {
      p.dashBudget = DASH_SPEED * DASH_T;
      p.dashBudgetT = 0.5;
      p.dashCD = DASH_CD;
      this.arena.events.push(['d', p.id]);
    }
    const cx = d.pos[0] / 10;
    const cy = d.pos[1] / 10;
    const base = SPEED * el * 1.3 + 10;
    const allowed = base + p.dashBudget;
    const dx = cx - p.x;
    const dy = cy - p.y;
    const dist = Math.hypot(dx, dy);
    let nx = cx;
    let ny = cy;
    if (boxHits(cx, cy, P_R - 1)) {
      nx = p.x;
      ny = p.y;
      p.corr = true;
    } else if (dist > allowed) {
      nx = p.x + (dx / dist) * allowed;
      ny = p.y + (dy / dist) * allowed;
      if (boxHits(nx, ny, P_R - 1)) {
        nx = p.x;
        ny = p.y;
      }
      p.corr = true;
    }
    p.dashBudget = Math.max(0, p.dashBudget - Math.max(0, Math.hypot(nx - p.x, ny - p.y) - base));
    p.x = nx;
    p.y = ny;
    this.pushInterp(p.id, p.x, p.y, p.aim, p.life);
  }
  pushInterp(id, x, y, aim, life) {
    let it = this.interps.get(id);
    if (!it || it.life !== life) {
      it = { buf: new S.Interp(), life, last: -1 };
      this.interps.set(id, it);
    }
    const t = Math.max(S.engine.time, it.last + 0.001);
    it.last = t;
    it.buf.push(t, { x, y, ax: Math.cos(aim), ay: Math.sin(aim) });
  }
  sampleInterp(id) {
    const it = this.interps.get(id);
    if (!it) return null;
    const s = it.buf.sample(S.engine.time - INTERP_DELAY);
    return s && fin(s.x) && fin(s.y) ? s : null;
  }
  onJoin(pl) {
    this.feed.push({ text: `${short(pl.name)} JOINED`, t: 4 });
    if (this.mode !== 'host' || this.arena.state !== 'play' || this.arena.players.has(pl.peer)) return;
    // A late joiner spawns straight away (with spawn protection) and starts from 0.
    const p = this.arena.addPlayer(pl.peer, { name: pl.name, ci: this.arena.freeColor(), ctrl: 'remote' });
    p.lastRecv = S.engine.time;
  }
  onLeave(pl) {
    this.feed.push({ text: `${short(pl.name)} LEFT`, t: 4 });
    this.interps.delete(pl.peer);
    if (this.mode === 'host') {
      this.arena.removePlayer(pl.peer);
      if (this.arena.players.size < 2) this.arena.finish('forfeit');
    } else if (this.mirror) this.mirror.players.delete(pl.peer);
  }
  /** Host migration: rebuild the authoritative state from the last snapshot and carry on. */
  becomeHost() {
    if (this.mode !== 'client' || !this.active) return;
    const net = S.net;
    const engine = S.engine;
    const arena = new Arena(this.matchId);
    const inRoom = new Map(net.players.map((p) => [p.peer, p]));
    const mir = this.mirror;
    if (mir) {
      arena.timeLeft = mir.tl;
      mir.k.forEach((t, i) => {
        if (arena.pickups[i] && fin(t)) arena.pickups[i].t = t;
      });
      for (const mp of mir.players.values()) {
        if (!inRoom.has(mp.id)) continue;
        const mine = mp.id === this.myId;
        const p = arena.addPlayer(mp.id, { name: inRoom.get(mp.id).name, ci: mp.ci, ctrl: mine ? 'local' : 'remote' }, false);
        Object.assign(p, {
          x: mine ? this.me.x : mp.x, y: mine ? this.me.y : mp.y, aim: mine ? this.me.aim : mp.aim, hp: mp.hp, shield: mp.shield,
          alive: mp.alive, protectT: mp.prot ? 0.5 : 0, rapidT: mp.rapidT, kills: mp.kills, deaths: mp.deaths, respawnT: mp.respawn,
          life: mp.life, lastRecv: engine.time,
        });
        if (mine) Object.assign(p, { dashCD: this.me.dashCD, dashT: this.me.dashT, dashDX: this.me.dashDX, dashDY: this.me.dashDY });
      }
    }
    for (const np of net.players) {
      if (arena.players.has(np.peer)) continue;
      const p = arena.addPlayer(np.peer, { name: np.name, ci: arena.freeColor(), ctrl: np.isMe ? 'local' : 'remote' });
      p.lastRecv = engine.time;
    }
    this.arena = arena;
    this.mode = 'host';
    this.vbullets = [];
    this.outbox = [];
    net.lock(true);
    toast('The host left. You are hosting now', 3);
    if (arena.players.size < 2) arena.finish('forfeit');
  }

  // ---- net: client side
  onSnapshot(d) {
    if (this.mode !== 'client') return;
    const now = S.engine.time;
    const players = new Map();
    for (const a of d.p) {
      if (!Array.isArray(a) || a.length < 13 || !a.every(fin)) continue;
      const [id, ci, x, y, aim, hp, sh, fl, k, de, rs, life, rp] = a;
      const mp = {
        id, ci: clamp(ci | 0, 0, COLORS.length - 1), x: x / 10, y: y / 10, aim: aim / 100, hp, shield: sh,
        alive: !!(fl & 1), prot: !!(fl & 2), rapid: !!(fl & 4), dashing: !!(fl & 8), corr: !!(fl & 16),
        kills: k, deaths: de, respawn: rs / 10, life, rapidT: rp / 10,
      };
      players.set(id, mp);
      if (id !== this.myId) this.pushInterp(id, mp.x, mp.y, mp.aim, life);
    }
    for (const id of [...this.interps.keys()]) if (!players.has(id)) this.interps.delete(id);
    this.mirror = { st: d.st, tl: fin(d.tl) ? d.tl / 10 : 0, w: d.w | 0, reason: String(d.r || ''), players, k: Array.isArray(d.k) ? d.k : [] };
    const mp = players.get(this.myId);
    if (mp) {
      if (mp.life !== this.me.life) {
        Object.assign(this.me, { x: mp.x, y: mp.y, aim: mp.aim, life: mp.life, dashT: 0, fireCD: 0.3 });
      } else if (mp.corr && mp.alive) {
        this.me.x = mp.x;
        this.me.y = mp.y;
      }
    }
    if (Array.isArray(d.e)) for (const e of d.e) if (Array.isArray(e)) this.fx(e);
    if (d.st === 1) this.endMatch();
  }

  // ---- effects from events (all modes)
  fx(e) {
    const me = this.myId;
    const kind = e[0];
    if (kind === 's') {
      const [, owner, x10, y10, a100] = e;
      if (!fin(x10) || !fin(y10) || !fin(a100)) return;
      const x = x10 / 10;
      const y = y10 / 10;
      if (this.mode === 'client') {
        if (owner === me) return; // already predicted
        this.spawnVisualBullet(owner, x, y, a100 / 100);
      }
      this.sparks.config.color = [this.colorOf(owner), '#ffffff'];
      this.sparks.burst(2, x, y);
      sfx.shoot(owner === me);
    } else if (kind === 'h') {
      const [, target, x10, y10, shooter, dmg] = e;
      if (!fin(x10) || !fin(y10)) return;
      const x = x10 / 10;
      const y = y10 / 10;
      if (this.mode === 'client') {
        // remove the visual bullet that made this hit (closest one from that shooter)
        let bi = -1;
        let bd = 20;
        this.vbullets.forEach((b, i) => {
          const d = Math.hypot(b.x - x, b.y - y);
          if (b.owner === shooter && d < bd) {
            bd = d;
            bi = i;
          }
        });
        if (bi >= 0) this.vbullets.splice(bi, 1);
      }
      this.sparks.config.color = dmg ? [this.colorOf(target), '#ffffff'] : ['#3ddcff', '#ffffff'];
      this.sparks.burst(dmg ? 8 : 4, x, y);
      if (target === me && dmg) {
        this.hurtFlash = 0.25;
        S.engine.camera.shake(3, 0.15);
        sfx.hurt();
      } else if (shooter === me) sfx.tick();
      else sfx.hit();
    } else if (kind === 'k') {
      const [, killer, victim, x10, y10] = e;
      if (fin(x10) && fin(y10)) {
        this.boom.config.color = [this.colorOf(victim), '#ffffff'];
        this.boom.burst(30, x10 / 10, y10 / 10);
      }
      const text = killer === victim || !this.hasPlayer(killer) ? `${short(this.nameOf(victim))} WAS ZAPPED` : `${short(this.nameOf(killer))} > ${short(this.nameOf(victim))}`;
      this.feed.push({ text, t: 4, color: this.colorOf(killer) });
      if (this.feed.length > 5) this.feed.shift();
      sfx.kill();
      if (killer === me && victim !== me) {
        this.myKills++;
        this.myStreak++;
        sfx.zap();
        unlock('first_zap');
        if (this.myStreak >= 3) unlock('arc_streak');
      }
      if (victim === me) {
        this.myStreak = 0;
        S.engine.camera.shake(6, 0.3);
      }
    } else if (kind === 'p') {
      const [, idx, pid] = e;
      const spot = PICKUP_SPOTS[idx];
      if (!spot) return;
      this.sparks.config.color = ['#ffffff', spot.kind === 'shield' ? '#3ddcff' : spot.kind === 'rapid' ? '#ffd93d' : '#7dff5a'];
      this.sparks.burst(12, spot.x, spot.y);
      if (pid === me) {
        sfx.pickup();
        const label = spot.kind === 'shield' ? 'SHIELD' : spot.kind === 'rapid' ? 'RAPID FIRE' : '+50 HEALTH';
        this.feed.push({ text: label, t: 2, color: '#ffffff' });
      }
    } else if (kind === 'd') {
      const [, pid] = e;
      if (this.mode === 'client' && pid === me) return;
      const v = this.viewPlayer(pid);
      if (v) this.trail.burst(5, v.x, v.y);
      if (pid === me) sfx.dash();
    }
  }
  hasPlayer(id) {
    return this.arena ? this.arena.players.has(id) : !!(this.mirror && this.mirror.players.has(id));
  }
  colorOf(id) {
    const p = this.arena ? this.arena.players.get(id) : this.mirror && this.mirror.players.get(id);
    return p ? COLORS[p.ci] : '#ffffff';
  }

  // ---- view model (what to draw)
  viewPlayers() {
    const out = [];
    if (this.arena) {
      for (const p of this.arena.players.values()) {
        let x = p.x;
        let y = p.y;
        let aim = p.aim;
        if (p.ctrl === 'remote') {
          const s = this.sampleInterp(p.id);
          if (s) {
            x = s.x;
            y = s.y;
            aim = Math.atan2(s.ay, s.ax);
          }
        }
        out.push({ id: p.id, ci: p.ci, x, y, aim, hp: p.hp, shield: p.shield, alive: p.alive, prot: p.protectT > 0, rapid: p.rapidT > 0, rapidT: p.rapidT,
          kills: p.kills, deaths: p.deaths, respawn: p.respawnT, dashCD: p.dashCD });
      }
    } else if (this.mirror) {
      for (const mp of this.mirror.players.values()) {
        const v = { ...mp };
        if (mp.id === this.myId) {
          v.x = this.me.x;
          v.y = this.me.y;
          v.aim = this.me.aim;
          v.dashCD = this.me.dashCD;
        } else {
          const s = this.sampleInterp(mp.id);
          if (s) {
            v.x = s.x;
            v.y = s.y;
            v.aim = Math.atan2(s.ay, s.ax);
          }
        }
        out.push(v);
      }
    }
    return out;
  }
  viewPlayer(id) {
    return this.viewPlayers().find((p) => p.id === id) || null;
  }

  // ---- end of match
  endMatch() {
    if (!this.active) return;
    this.active = false;
    S.doneMatches.add(this.matchId);
    S.match = null;
    let rows;
    let winner;
    let reason;
    if (this.arena) {
      rows = this.arena.ranking().map((p) => ({ id: p.id, name: p.name, ci: p.ci, kills: p.kills, deaths: p.deaths }));
      winner = this.arena.winner;
      reason = this.arena.reason;
    } else {
      rows = [...this.mirror.players.values()]
        .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.id - b.id)
        .map((p) => ({ id: p.id, name: this.nameOf(p.id), ci: p.ci, kills: p.kills, deaths: p.deaths }));
      winner = this.mirror.w;
      reason = this.mirror.reason;
    }
    if (this.mode === 'host') S.net.lock(false);
    const mine = rows.find((r) => r.id === this.myId);
    const myKills = mine ? mine.kills : this.myKills;
    if (winner && winner === this.myId) {
      unlock('arena_champion');
      sfx.win();
    }
    if (myKills > S.best) {
      S.best = myKills;
      S.engine.storage.set('best', S.best);
    }
    S.engine.scenes.replace(new ScoreScene({ rows, winner, myId: this.myId, online: this.online, reason, bots: this.mode === 'offline' ? this.arena.players.size - 1 : 0, myKills }));
  }

  // ---- render
  render(engine) {
    const r = engine.renderer;
    r.drawSprite(S.art.arena, 0, 0);
    // pickups
    const avail = (i) => (this.arena ? this.arena.pickups[i].t <= 0 : this.mirror ? !(this.mirror.k[i] > 0) : false);
    PICKUP_SPOTS.forEach((pk, i) => {
      if (!avail(i)) {
        r.drawCircle(pk.x, pk.y, 5, '#3a4470', { outline: 1, alpha: 0.6 });
        return;
      }
      const bob = Math.sin(engine.time * 3 + i) * 1.5;
      r.setBlend('additive');
      r.drawCircle(pk.x, pk.y, 11 + Math.sin(engine.time * 5 + i) * 1.5, pk.kind === 'shield' ? '#3ddcff' : pk.kind === 'rapid' ? '#ffd93d' : '#7dff5a', { alpha: 0.18 });
      r.setBlend('normal');
      r.drawSprite(S.art.sheet, pk.x, pk.y + bob, { frame: FR[pk.kind], originX: 0.5, originY: 0.5 });
    });
    const players = this.viewPlayers();
    // bullets
    const bullets = this.arena ? this.arena.bullets : this.vbullets;
    r.setBlend('additive');
    for (const b of bullets) {
      const col = this.colorOf(b.owner);
      r.drawLine(b.x - b.vx * 0.025, b.y - b.vy * 0.025, b.x, b.y, col, 2);
      r.drawCircle(b.x, b.y, 3.5, col, { alpha: 0.45 });
    }
    r.setBlend('normal');
    for (const b of bullets) r.drawCircle(b.x, b.y, 1.5, '#ffffff');
    // players
    for (const p of players) {
      if (!p.alive) continue;
      const col = COLORS[p.ci];
      const blink = p.prot && Math.floor(engine.time * 12) % 2 === 0;
      r.drawCircle(p.x + 1, p.y + 3, 7, '#000000', { alpha: 0.4 });
      if (p.rapid) {
        r.setBlend('additive');
        r.drawCircle(p.x, p.y, 10 + Math.sin(engine.time * 20) * 1, '#ffd93d', { alpha: 0.2 });
        r.setBlend('normal');
      }
      r.drawSprite(S.art.sheet, p.x, p.y, { frame: FR.gun, originX: 0.5, originY: 0.5, rotation: p.aim, tint: col });
      r.drawSprite(S.art.sheet, p.x, p.y, { frame: FR.body, originX: 0.5, originY: 0.5, rotation: p.aim, tint: col, alpha: blink ? 0.45 : 1 });
      if (p.shield > 0) r.drawCircle(p.x, p.y, 10, '#3ddcff', { outline: 1, alpha: 0.5 + 0.3 * Math.sin(engine.time * 8) });
      if (p.prot) r.drawCircle(p.x, p.y, 11, '#ffffff', { outline: 1, alpha: 0.35 });
      if (p.id !== this.myId) {
        textAt(r, short(this.nameOf(p.id), 10), p.x, p.y - 17, { align: 'center', color: col, shadow: '#000000' });
        r.drawRect(p.x - 8, p.y - 12, 16, 2, '#000000', { alpha: 0.6 });
        r.drawRect(p.x - 8, p.y - 12, (16 * Math.max(0, p.hp)) / HP, 2, col);
      }
    }
    this.trail.draw(r);
    this.sparks.draw(r);
    this.boom.draw(r);
    if (this.photo) {
      // photo mode: this frame has no HUD (and never shows the room code)
      this.photo = false;
      engine.platform.shareScreenshot({ caption: 'Volt Arena' });
      return;
    }
    this.renderHud(engine, players);
  }

  renderHud(engine, players) {
    const r = engine.renderer;
    const me = players.find((p) => p.id === this.myId);
    const tl = this.arena ? this.arena.timeLeft : this.mirror ? this.mirror.tl : MATCH_T;
    r.ui(() => {
      if (this.hurtFlash > 0) r.drawRect(0, 0, W, H, '#ff2040', { alpha: this.hurtFlash });
      r.drawRect(0, 0, W, TOP, '#070914');
      r.drawRect(0, TOP - 1, W, 1, '#3a4470');
      if (me) {
        r.drawText('HP', 6, 12, { font: 'pixel', size: 8, baseline: 'middle', color: '#c0cbdc' });
        r.drawRect(22, 7, 100, 10, '#2a1830');
        r.drawRect(22, 7, Math.max(0, me.hp), 10, me.hp > 40 ? COLORS[me.ci] : '#ff4040');
        if (me.shield > 0) r.drawRect(22, 15, (me.shield / SHIELD) * 100, 2, '#3ddcff');
        r.drawRect(22, 7, 100, 10, '#c0cbdc', { outline: 1, alpha: 0.5 });
        const dashReady = !(me.dashCD > 0);
        r.drawText('DASH', 132, 12, { font: 'pixel', size: 8, baseline: 'middle', color: dashReady ? '#ffffff' : '#5d6488' });
        r.drawRect(132, 17, 24, 2, '#2a3358');
        r.drawRect(132, 17, 24 * (1 - clamp((me.dashCD || 0) / DASH_CD, 0, 1)), 2, '#3ddcff');
        if (me.rapid) r.drawText('RAPID', 164, 12, { font: 'pixel', size: 8, baseline: 'middle', color: '#ffd93d' });
      } else textAt(r, 'SPECTATING - YOU JOIN THE NEXT ROUND', 6, 12, { color: '#c0cbdc' });
      r.drawText(fmtTime(tl), W / 2, 12, { font: 'pixel', size: 16, align: 'center', baseline: 'middle', color: tl < 30 ? '#ff8a3d' : '#ffffff' });
      // scores (sorted), right aligned
      const sorted = [...players].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
      let x = W - 8 - (engine.input.lastDevice === 'touch' ? 26 : 0);
      for (let i = sorted.length - 1; i >= 0; i--) {
        const p = sorted[i];
        const s = String(p.kills);
        const w = s.length * 6 + 14;
        x -= w;
        r.drawRect(x, 7, 9, 10, COLORS[p.ci]);
        if (p.id === this.myId) r.drawRect(x - 1, 6, 11, 12, '#ffffff', { outline: 1 });
        r.drawText(s, x + 12, 12, { font: 'pixel', size: 8, baseline: 'middle', color: '#ffffff' });
        x -= 6;
      }
      r.drawText(`/${KILLS_TO_WIN}`, x - 2, 12, { font: 'pixel', size: 8, baseline: 'middle', align: 'right', color: '#5d6488' });
      // kill feed
      this.feed.forEach((f, i) => textAt(r, f.text, W - 8, TOP + 10 + i * 11, { align: 'right', color: f.color || '#c0cbdc', alpha: Math.min(1, f.t * 2), shadow: '#000000' }));
      // centre messages
      if (this.banner > 0) {
        const a = Math.min(1, this.banner);
        r.drawText(`FIRST TO ${KILLS_TO_WIN}`, W / 2, 110, { font: 'pixel', size: 24, align: 'center', baseline: 'middle', color: '#ffd93d', alpha: a, shadow: '#000000' });
        r.drawText(this.online ? 'ONLINE MATCH' : `OFFLINE VS ${this.arena.players.size - 1} BOT${this.arena.players.size > 2 ? 'S' : ''}`, W / 2, 134, { font: 'pixel', size: 8, align: 'center', baseline: 'middle', color: '#ffffff', alpha: a });
      }
      if (me && !me.alive) {
        r.drawText('ELIMINATED', W / 2, H / 2 - 10, { font: 'pixel', size: 24, align: 'center', baseline: 'middle', color: '#ff4fa3', shadow: '#000000' });
        r.drawText(`RESPAWN IN ${Math.max(0, me.respawn).toFixed(1)}`, W / 2, H / 2 + 14, { font: 'pixel', size: 8, align: 'center', baseline: 'middle', color: '#ffffff' });
      }
      if (this.online) {
        const rtt = S.net.rtt;
        const host = this.mode === 'host' ? 'HOST' : '';
        r.drawText(`${host}${host && fin(rtt) ? '  ' : ''}${fin(rtt) ? `RTT ${Math.round(rtt)}MS` : ''}`, 6, H - 8, { font: 'pixel', size: 8, baseline: 'middle', color: '#5d6488' });
      }
      if (engine.audio.muted) r.drawText('MUTED', W - 6, H - 8, { font: 'pixel', size: 8, align: 'right', baseline: 'middle', color: '#5d6488' });
      // crosshair
      const c = this.ctl;
      if (me && me.alive && c.aimSrc === 'mouse' && engine.input.mouse.inside) {
        const m = engine.input.mouse;
        r.drawCircle(m.x, m.y, 5, COLORS[me.ci], { outline: 1 });
        r.drawRect(m.x - 0.5, m.y - 0.5, 1, 1, '#ffffff');
      } else if (me && me.alive && c.aimSrc !== 'mouse') {
        const sx = me.x + Math.cos(me.aim) * 40;
        const sy = me.y + Math.sin(me.aim) * 40 + TOP;
        r.drawCircle(sx, sy, 3, COLORS[me.ci], { outline: 1, alpha: 0.7 });
      }
      if (engine.input.lastDevice === 'touch') this.renderTouch(r);
      if (this.menu) {
        r.drawRect(0, 0, W, H, '#05060f', { alpha: 0.6 });
        engine.ui.panel(W / 2 - 110, 104, 220, 144);
        r.drawText(this.online ? 'MATCH MENU' : 'PAUSED', W / 2, 126, { font: 'pixel', size: 16, align: 'center', baseline: 'middle', color: '#ffd93d' });
        if (this.online) r.drawText('THE MATCH KEEPS RUNNING', W / 2, 140, { font: 'pixel', size: 8, align: 'center', baseline: 'middle', color: '#7d86b0' });
      }
      drawToasts(r);
    });
  }
  renderTouch(r) {
    const c = this.ctl;
    const ring = (x, y, rad, a) => r.drawCircle(x, y, rad, '#ffffff', { outline: 2, alpha: a });
    if (c.stick) {
      ring(c.stick.startX, c.stick.startY, 32, 0.35);
      r.drawCircle(c.stick.x, c.stick.y, 12, '#ffffff', { alpha: 0.3 });
    } else ring(70, H - 70, 32, 0.15);
    if (c.aimTouch) {
      ring(c.aimTouch.startX, c.aimTouch.startY, 32, 0.35);
      r.drawCircle(c.aimTouch.x, c.aimTouch.y, 12, '#ff4fa3', { alpha: 0.35 });
    }
    r.drawCircle(W - 44, H - 44, 22, '#3ddcff', { alpha: 0.2 });
    ring(W - 44, H - 44, 22, 0.5);
    r.drawText('DASH', W - 44, H - 44, { font: 'pixel', size: 8, align: 'center', baseline: 'middle', color: '#ffffff' });
  }
}

// ------------------------------------------------------------------ scoreboard
class ScoreScene {
  constructor(o) {
    Object.assign(this, o);
    this.t = 0;
    this.focused = false;
    this.result = null;
    this.submitted = false;
  }
  enter(engine) {
    engine.camera.x = 0;
    engine.camera.y = 0;
    if (!this.submitted) {
      this.submitted = true;
      const p = engine.platform.submitScore(this.myKills);
      if (p && typeof p.then === 'function') p.then((res) => (this.result = res)).catch(() => {});
    }
  }
  update(engine, dt) {
    this.t += dt;
    tickToasts(dt);
    const ui = engine.ui;
    const bx = W / 2 - 100;
    if (engine.input.actionPressed('photo') && typeof engine.platform.shareScreenshot === 'function') engine.platform.shareScreenshot({ caption: 'Volt Arena results' });
    if (this.t < 0.8) return;
    if (!this.focused) {
      this.focused = true;
      ui.focus = this.online ? 'back' : 'again';
    }
    if (this.leaving) return;
    if (this.online) {
      if (!S.net.room || ui.button('back', 'BACK TO ROOM', bx, 290, 200, 24) || this.t > 20) {
        this.leaving = true;
        goLobby('');
      }
    } else {
      if (ui.button('again', 'PLAY AGAIN', bx, 280, 200, 24)) engine.scenes.replace(new MatchScene({ mode: 'offline', bots: this.bots }));
      if (ui.button('menu', 'MENU', bx, 310, 200, 24)) {
        this.leaving = true;
        goLobby('');
      }
    }
  }
  render(engine) {
    const r = engine.renderer;
    r.ui(() => {
      r.drawSprite(S.art.arena, 0, TOP, { alpha: 0.25 });
      r.drawRect(0, 0, W, H, '#05060f', { alpha: 0.6 });
      const win = this.rows.find((x) => x.id === this.winner);
      const title = !this.winner ? 'DRAW' : this.winner === this.myId ? 'YOU WIN!' : `${short(win ? win.name : 'PLAYER', 12).toUpperCase()} WINS`;
      textAt(r, title, W / 2, 46, { align: 'center', size: 32, color: win ? COLORS[win.ci] : '#ffffff' });
      const why = this.reason === 'kills' ? `FIRST TO ${KILLS_TO_WIN} ELIMINATIONS` : this.reason === 'time' ? 'TIME UP - MOST ELIMINATIONS' : 'NOT ENOUGH PLAYERS LEFT';
      textAt(r, why, W / 2, 74, { align: 'center', color: '#7d86b0' });
      const px = W / 2 - 160;
      engine.ui.panel(px, 92, 320, 28 + this.rows.length * 22);
      textAt(r, 'PLAYER', px + 36, 106, { color: '#7d86b0' });
      textAt(r, 'ELIMS', px + 220, 106, { color: '#7d86b0', align: 'right' });
      textAt(r, 'DEATHS', px + 296, 106, { color: '#7d86b0', align: 'right' });
      this.rows.forEach((row, i) => {
        const y = 128 + i * 22;
        textAt(r, `${i + 1}`, px + 14, y, { color: '#c0cbdc' });
        r.drawRect(px + 24, y - 4, 8, 8, COLORS[row.ci]);
        textAt(r, short(row.name, 16) + (row.id === this.myId ? ' (YOU)' : ''), px + 36, y, { color: row.id === this.myId ? '#ffd93d' : '#ffffff' });
        textAt(r, String(row.kills), px + 220, y, { align: 'right', color: '#ffffff' });
        textAt(r, String(row.deaths), px + 296, y, { align: 'right', color: '#c0cbdc' });
      });
      const res = this.result;
      const info = res && res.personalBest ? `NEW PERSONAL BEST: ${this.myKills} ELIMINATIONS` : `YOU SCORED ${this.myKills} ELIMINATION${this.myKills === 1 ? '' : 'S'}`;
      textAt(r, info, W / 2, 128 + this.rows.length * 22 + 14, { align: 'center', color: '#ffd93d' });
      if (this.online) textAt(r, `BACK TO THE ROOM IN ${Math.max(0, Math.ceil(20 - this.t))}`, W / 2, 326, { align: 'center', color: '#5d6488' });
      drawToasts(r);
    });
  }
}

// ------------------------------------------------------------------ game entry
export default {
  async load(engine) {
    S.engine = engine;
    const rnd = rngOf(7);
    S.art = {
      sheet: engine.assets.spriteSheet(engine.assets.createTexture(128, 16, (ctx) => drawSheet(ctx)), 16, 16),
      arena: engine.assets.createTexture(AW, AH, (ctx) => drawArenaTexture(ctx, rnd)),
    };
    S.best = engine.storage.get('best', 0) || 0;
    S.bots = clamp(engine.storage.get('bots', 2) | 0 || 2, 1, 3);
    if (engine.storage.get('muted', false)) engine.audio.muted = true;
    const theme = engine.ui.theme;
    theme.font = 'pixel';
    theme.textSize = 16;
    Object.assign(theme, {
      buttonColor: '#1b2350', buttonHoverColor: '#2c3a80', buttonDownColor: '#0c1024', buttonBorder: '#3ddcff',
      focusColor: '#ffd93d', panelColor: '#0c1024', panelBorder: '#3a4470', fieldColor: '#070914', fieldBorder: '#3ddcff',
    });
    engine.renderer.background = '#05060f';
    wireNet(engine);
    await engine.scenes.push(new LobbyScene());
  },
};

// Exposed for headless tests (not used by the engine).
export const _internals = { Arena, MAP, SPAWNS, PICKUP_SPOTS, solidAt, flowField, nextWaypoint, newBot, rngOf, S, MatchScene, LobbyScene, ScoreScene, onNetMessage };
