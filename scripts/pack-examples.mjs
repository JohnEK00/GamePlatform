#!/usr/bin/env node
// Packs every examples/<name>/ (containing game.json) into examples/dist/<name>.zip,
// with game.json at the zip root, validating it against docs/GAME_FORMAT.md first.
// Usage (from the repo root):  node scripts/pack-examples.mjs [name ...]
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const examplesDir = join(root, 'examples');
const outDir = join(examplesDir, 'dist');

const ALLOWED = new Set(['.json', '.js', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.txt', '.wav', '.mp3', '.ogg', '.css', '.woff2', '.ttf', '.fnt']);
const MAX_FILES = 2000;
const MAX_UNCOMPRESSED = 200 * 1024 * 1024;
const MAX_COMPRESSED = 50 * 1024 * 1024;

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue; // skip dotfiles (.DS_Store etc.)
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p));
    else if (st.isFile()) out.push(p);
  }
  return out;
}

const ACH_ID = /^[a-z0-9_-]{1,32}$/;
const MAX_ACHIEVEMENTS = 50;
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);

/** game.json "achievements" (optional) — docs/GAME_FORMAT.md "v2 additions". Returns error strings. */
function validateAchievements(list, files) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) return ['"achievements" must be an array'];
  const errs = [];
  if (list.length > MAX_ACHIEVEMENTS) errs.push(`"achievements" has ${list.length} entries (max ${MAX_ACHIEVEMENTS})`);
  const seen = new Set();
  list.forEach((a, i) => {
    const at = `achievements[${i}]`;
    if (!a || typeof a !== 'object' || Array.isArray(a)) return void errs.push(`${at} must be an object`);
    if (typeof a.id !== 'string' || !ACH_ID.test(a.id)) errs.push(`${at}.id must match ${ACH_ID}`);
    else if (seen.has(a.id)) errs.push(`${at}.id "${a.id}" is duplicated`);
    else seen.add(a.id);
    if (typeof a.name !== 'string' || a.name.length < 1 || a.name.length > 60) errs.push(`${at}.name must be a string of 1–60 chars`);
    if (a.description !== undefined && (typeof a.description !== 'string' || a.description.length > 200))
      errs.push(`${at}.description must be a string of at most 200 chars`);
    if (a.icon !== undefined) {
      if (typeof a.icon !== 'string' || a.icon.startsWith('/') || a.icon.split(/[\\/]/).includes('..'))
        errs.push(`${at}.icon must be a bundle-relative path`);
      else if (!IMAGE_EXT.has(extname(a.icon).toLowerCase())) errs.push(`${at}.icon "${a.icon}" is not an image`);
      else if (!files.includes(a.icon.replace(/^\.\//, ''))) errs.push(`${at}.icon "${a.icon}" not found in bundle`);
    }
  });
  return errs;
}

/** game.json "leaderboard" (optional) — docs/GAME_FORMAT.md "F001 additions". Unknown keys are ignored. */
function validateLeaderboard(lb) {
  if (lb === undefined) return [];
  if (!lb || typeof lb !== 'object' || Array.isArray(lb)) return ['"leaderboard" must be an object'];
  const errs = [];
  if (lb.order !== undefined && lb.order !== 'desc' && lb.order !== 'asc') errs.push('leaderboard.order must be "desc" or "asc"');
  if (lb.format !== undefined && lb.format !== 'number' && lb.format !== 'time') errs.push('leaderboard.format must be "number" or "time"');
  if (lb.label !== undefined && (typeof lb.label !== 'string' || lb.label.trim().length > 24))
    errs.push('leaderboard.label must be a string of at most 24 chars (trimmed)');
  return errs;
}

/**
 * game.json "multiplayer" (optional, strict) — docs/features/F060-online-multiplayer.md. Mirrors the backend:
 * mode "coop"|"pvp" (required), maxPlayers integer 2–8 (required), minPlayers integer 1–maxPlayers (default 1).
 * Unknown keys inside the block are ignored.
 */
function validateMultiplayer(mp) {
  if (mp === undefined) return [];
  if (!mp || typeof mp !== 'object' || Array.isArray(mp)) return ['"multiplayer" must be an object'];
  const errs = [];
  if (mp.mode !== 'coop' && mp.mode !== 'pvp') errs.push('multiplayer.mode must be "coop" or "pvp"');
  const maxOk = Number.isInteger(mp.maxPlayers) && mp.maxPlayers >= 2 && mp.maxPlayers <= 8;
  if (!maxOk) errs.push('multiplayer.maxPlayers must be an integer 2–8');
  if (mp.minPlayers !== undefined) {
    const hi = maxOk ? mp.maxPlayers : 8;
    if (!Number.isInteger(mp.minPlayers) || mp.minPlayers < 1 || mp.minPlayers > hi)
      errs.push(`multiplayer.minPlayers must be an integer 1–${maxOk ? 'maxPlayers' : 8}`);
  }
  return errs;
}

// game.json "actions" (optional, strict) — docs/GAME_FORMAT.md "F009 additions". Mirrors the backend's
// parse_actions so a packed example never gets a 422 on upload.
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const DIGITS = '0123456789'.split('');
const BINDABLE_KEYS = new Set([
  ...LETTERS.map((l) => `Key${l}`), ...DIGITS.map((d) => `Digit${d}`), ...DIGITS.map((d) => `Numpad${d}`),
  'NumpadAdd', 'NumpadSubtract', 'NumpadMultiply', 'NumpadDivide', 'NumpadDecimal', 'NumpadEnter',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Enter', 'Backspace',
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight',
  'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Backquote', 'Comma', 'Period', 'Slash', 'IntlBackslash',
  'Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'Mouse0', 'Mouse1', 'Mouse2',
]);
const GAMEPAD_BUTTONS = new Set(['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'LS', 'RS', 'Up', 'Down', 'Left', 'Right']);
if (BINDABLE_KEYS.size !== 86) throw new Error('pack-examples: the bindable key table must have 86 codes');
const ACTION_ID = /^[a-z0-9_-]{1,32}$/;
const BAD_NAME_CHARS = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u202a-\\u202e\\u2066-\\u2069]');

function validateActions(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) return ['"actions" must be an array'];
  const errs = [];
  if (list.length > 32) errs.push(`"actions" has ${list.length} entries (max 32)`);
  const seen = new Set();
  list.forEach((a, i) => {
    const at = `actions[${i}]`;
    if (!a || typeof a !== 'object' || Array.isArray(a)) return void errs.push(`${at} must be an object`);
    if (typeof a.id !== 'string' || !ACTION_ID.test(a.id)) errs.push(`${at}.id must match ${ACTION_ID}`);
    else if (seen.has(a.id)) errs.push(`${at}.id "${a.id}" is duplicated`);
    else seen.add(a.id);
    const name = typeof a.name === 'string' ? a.name.trim() : null;
    if (name === null || Array.from(name).length < 1 || Array.from(name).length > 40) errs.push(`${at}.name must be a string of 1–40 chars (trimmed)`);
    else if (BAD_NAME_CHARS.test(name)) errs.push(`${at}.name contains control or bidi characters`);
    const lists = [['keys', 3, BINDABLE_KEYS], ['gamepad', 2, GAMEPAD_BUTTONS]];
    let bindings = 0;
    for (const [field, max, table] of lists) {
      const v = a[field];
      if (v === undefined) continue;
      if (!Array.isArray(v)) { errs.push(`${at}.${field} must be an array`); continue; }
      if (v.length > max) errs.push(`${at}.${field} has ${v.length} entries (max ${max})`);
      v.forEach((k, j) => {
        if (typeof k !== 'string' || !table.has(k)) errs.push(`${at}.${field}[${j}] ${JSON.stringify(k)} can't be bound`);
        else if (v.indexOf(k) !== j) errs.push(`${at}.${field}[${j}] "${k}" is duplicated`);
      });
      bindings += v.length;
    }
    if (bindings === 0) errs.push(`${at} needs at least one key or gamepad button`);
  });
  return errs;
}

function validateMeta(meta, files, name) {
  const errs = [];
  if (!meta || typeof meta !== 'object') errs.push('game.json must be an object');
  if (typeof meta.name !== 'string' || !meta.name.trim()) errs.push('"name" is required');
  if (typeof meta.entry !== 'string' || !/\.js$/.test(meta.entry) || meta.entry.startsWith('/') || meta.entry.split(/[\\/]/).includes('..'))
    errs.push('"entry" must be a relative .js path');
  else if (!files.includes(meta.entry)) errs.push(`entry "${meta.entry}" not found in bundle`);
  for (const k of ['width', 'height'])
    if (!Number.isInteger(meta[k]) || meta[k] < 64 || meta[k] > 4096) errs.push(`"${k}" must be an integer 64–4096`);
  errs.push(...validateAchievements(meta.achievements, files));
  errs.push(...validateLeaderboard(meta.leaderboard));
  errs.push(...validateActions(meta.actions));
  errs.push(...validateMultiplayer(meta.multiplayer));
  // "controls" is lenient on the server (never a 422); here an over-long hint is a packing error, since
  // the server would silently cut it to 300 chars.
  if (typeof meta.controls === 'string' && meta.controls.trim().length > 300) errs.push('"controls" is longer than 300 chars');
  if (errs.length) throw new Error(`${name}: invalid game.json:\n  - ${errs.join('\n  - ')}`);
}

async function pack(name) {
  const dir = join(examplesDir, name);
  const files = walk(dir).map((f) => relative(dir, f).split(sep).join('/'));
  if (!files.includes('game.json')) return null;
  const meta = JSON.parse(readFileSync(join(dir, 'game.json'), 'utf8'));
  validateMeta(meta, files, name);
  if (files.length > MAX_FILES) throw new Error(`${name}: too many files (${files.length})`);

  const zip = new JSZip();
  let total = 0;
  for (const rel of files.sort()) {
    const ext = extname(rel).toLowerCase();
    if (!ALLOWED.has(ext)) {
      console.warn(`  skipping ${name}/${rel} (extension ${ext || '(none)'} not allowed)`);
      continue;
    }
    const data = readFileSync(join(dir, rel));
    total += data.length;
    zip.file(rel, data, { date: new Date('2024-01-01T00:00:00Z') });
  }
  if (total > MAX_UNCOMPRESSED) throw new Error(`${name}: bundle too large uncompressed`);
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  if (buf.length > MAX_COMPRESSED) throw new Error(`${name}: zip too large`);
  mkdirSync(outDir, { recursive: true });
  const out = join(outDir, `${name}.zip`);
  writeFileSync(out, buf);
  return { out, files: files.length, size: buf.length, title: meta.name, achievements: meta.achievements?.length ?? 0, actions: meta.actions?.length ?? 0, leaderboard: meta.leaderboard, multiplayer: meta.multiplayer };
}

const only = process.argv.slice(2);
const names = readdirSync(examplesDir).filter(
  (n) => n !== 'dist' && !n.startsWith('.') && statSync(join(examplesDir, n)).isDirectory() && (only.length === 0 || only.includes(n)),
);
let count = 0;
let failed = false;
for (const n of names) {
  try {
    const r = await pack(n);
    if (!r) continue;
    count++;
    console.log(`packed ${r.title.padEnd(16)} → ${relative(root, r.out).split(sep).join('/')}  (${r.files} files, ${(r.size / 1024).toFixed(1)} KB, ${r.achievements} achievements, ${r.actions} actions, leaderboard ${r.leaderboard?.order ?? 'desc'}/${r.leaderboard?.format ?? 'number'}${r.leaderboard?.label ? ` "${r.leaderboard.label}"` : ''}${r.multiplayer ? `, online ${r.multiplayer.mode} ${r.multiplayer.minPlayers ?? 1}–${r.multiplayer.maxPlayers}` : ''})`);
  } catch (e) {
    failed = true;
    console.error(`✗ ${e.message}`);
  }
}
if (count === 0 && !failed) console.warn('No examples found (expected examples/<name>/game.json).');
process.exit(failed ? 1 : 0);
