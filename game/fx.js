// arena_fx_sprites (arena-fx-native.cpp) in JS: the effect sprites of a wire snapshot - jetpack
// smoke and rocket puffs, rockets and their trails, grenades, explosions (flash, ring, smoke,
// sparks) - as ArenaSpriteBatch rows (16 floats each; the first alphaCount premultiplied-alpha
// sprites sorted far to near, then the additive ones). Same numbers and order as the C++.
import { WIRE, PLAYERS } from "../engine/world.js";

const TAU = 6.28318530717958647692, TICK = 1 / 30, SMOKE_LIFE = 10;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (v, s) => [v[0] * s, v[1] * s, v[2] * s];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v) => { const l = Math.hypot(v[0], v[1], v[2]); return l ? scale(v, 1 / l) : [0, 1, 0]; };
const distance = (a, b) => { const d = sub(a, b); return Math.hypot(d[0], d[1], d[2]); };

// CPython's integer-seed MT19937 and 53-bit random() (as the C++ port).
class Random {
  constructor(seed) {
    const s = new Uint32Array(624);
    s[0] = 19650218;
    for (let i = 1; i < 624; ++i) s[i] = (Math.imul(1812433253, s[i - 1] ^ (s[i - 1] >>> 30)) + i) >>> 0;
    let i = 1;
    for (let k = 624; k; --k) {
      s[i] = ((s[i] ^ Math.imul(s[i - 1] ^ (s[i - 1] >>> 30), 1664525)) + (seed >>> 0)) >>> 0;
      if (++i >= 624) { s[0] = s[623]; i = 1; }
    }
    for (let k = 623; k; --k) {
      s[i] = ((s[i] ^ Math.imul(s[i - 1] ^ (s[i - 1] >>> 30), 1566083941)) - i) >>> 0;
      if (++i >= 624) { s[0] = s[623]; i = 1; }
    }
    s[0] = 0x80000000;
    this.s = s; this.index = 624;
  }
  word() {
    const s = this.s;
    if (this.index >= 624) {
      let k = 0;
      const mag = (y) => (y & 1 ? 0x9908b0df : 0);
      for (; k < 227; ++k) { const y = (s[k] & 0x80000000) | (s[k + 1] & 0x7fffffff); s[k] = s[k + 397] ^ (y >>> 1) ^ mag(y); }
      for (; k < 623; ++k) { const y = (s[k] & 0x80000000) | (s[k + 1] & 0x7fffffff); s[k] = s[k - 227] ^ (y >>> 1) ^ mag(y); }
      const y = (s[623] & 0x80000000) | (s[0] & 0x7fffffff);
      s[623] = s[396] ^ (y >>> 1) ^ mag(y);
      this.index = 0;
    }
    let y = s[this.index++];
    y ^= y >>> 11; y ^= (y << 7) & 0x9d2c5680; y ^= (y << 15) & 0xefc60000; y ^= y >>> 18;
    return y >>> 0;
  }
  next() { const a = this.word() >>> 5, b = this.word() >>> 6; return (a * 67108864 + b) * (1 / 9007199254740992); }
  uniform(lo, hi) { return lo + (hi - lo) * this.next(); }
}
export { Random };

const patternCache = new Map();
function patterns(identity) {
  let p = patternCache.get(identity);
  if (p) return p;
  const rng = new Random(identity >>> 0);
  p = [];
  for (let i = 0; i < 20; ++i) p.push({ angle: TAU * rng.next(), reach: rng.uniform(0.35, 1), rise: rng.uniform(0.45, 1.3), size: rng.uniform(0.7, 1.35) });
  if (patternCache.size > 256) patternCache.clear();
  patternCache.set(identity, p);
  return p;
}

const MAX = 768;
export function fxSprites(wire, eye, yaw, pitch, delay, rows /* Float32Array(768*16) */) {
  const w = new DataView(wire);
  const right = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const up = [-Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), -Math.cos(yaw) * Math.sin(pitch)];
  const forward = cross(right, up);
  const alpha = [], light = [];
  let valid = true;
  const f32 = new Float32Array(1);
  const put = (point, width, height, rgb, opacity, kind, seed = 0, br = null, bu = null, softness = 0.12) => {
    if (opacity <= 0.005 || !valid) return;
    if (alpha.length + light.length >= MAX) { valid = false; return; }
    const r = br || right, u = bu || up;
    const row = [point[0], point[1], point[2], kind, r[0] * width, r[1] * width, r[2] * width, seed,
                 u[0] * height, u[1] * height, u[2] * height, softness, rgb[0], rgb[1], rgb[2], opacity];
    if (kind === 0) alpha.push({ row, depth: dot(point, forward) }); else light.push(row);
  };
  void f32;
  const slot = w.getUint32(4, true);
  const L = WIRE.PLAYERS_AT + WIRE.PLAYER * slot;
  const local = { present: w.getUint32(L, true), health: w.getInt32(L + 4, true), vehicle: w.getInt32(L + 28, true),
                  weapon: w.getInt32(L + 20, true), x: w.getFloat64(L + 48, true), y: w.getFloat64(L + 88, true), z: w.getFloat64(L + 56, true) };
  const ownView = local.present && local.health > 0 && local.vehicle < 0 && distance(eye, [local.x, local.y + 1.86, local.z]) < 0.9
    && (local.weapon === 2 || local.weapon === 3);
  let ownLaunch = [0, 0, 0];
  if (ownView) {
    const reach = (local.weapon === 2 ? 0.74 : 0.17) * 0.78, height = (local.weapon === 2 ? 0.020 : 0) * 0.78;
    const ahead = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    ownLaunch = [ahead[0] * (0.94 + reach) + Math.cos(yaw) * 0.26 - Math.sin(yaw) * Math.sin(pitch) * height,
                 ahead[1] * (0.94 + reach) - 0.28 + Math.cos(pitch) * height,
                 ahead[2] * (0.94 + reach) - Math.sin(yaw) * 0.26 - Math.cos(yaw) * Math.sin(pitch) * height];
  }
  const smokes = w.getUint32(36, true);
  for (let i = 0; i < smokes; ++i) {
    const o = WIRE.SMOKE_AT + 20 * i;
    const stamp = w.getUint32(o, true), sx = w.getInt32(o + 4, true), sy = w.getInt32(o + 8, true), sz = w.getInt32(o + 12, true);
    const age = w.getInt32(o + 16, true) * TICK + delay;
    const seed = stamp % 103;
    if (stamp >= 2 ** 30) {
      const life = age / 3;
      if (life >= 1) continue;
      const point = [sx * 0.1 + 0.11 * age * Math.sin(seed), sy * 0.1 + 0.10 * age, sz * 0.1 + 0.11 * age * Math.cos(seed)];
      const off = sub(point, eye);
      if (dot(off, off) > 170 * 170 || dot(off, forward) < -3) continue;
      const growth = Math.sqrt(life), radius = 0.28 + 0.92 * growth;
      const opacity = (0.50 - 0.22 * growth) * Math.min(1, (1 - life) / 0.4) * Math.min(1, 0.38 + 7 * age);
      put(point, radius, radius * (0.79 + 0.10 * Math.sin(seed)), [0.80, 0.81, 0.82], opacity, 0, seed * 0.21);
      continue;
    }
    const life = age / SMOKE_LIFE;
    if (age < 0 || life >= 1) continue;
    const growth = Math.sqrt(life), radius = 0.56 + 1.49 * growth;
    const opacity = (0.48 - 0.19 * growth) * Math.min(1, (1 - life) / 0.4) * Math.min(1, 0.38 + 7 * age);
    const point = [sx * 0.1 + 0.11 * age * Math.sin(seed), sy * 0.1 + 0.14 * age, sz * 0.1 + 0.11 * age * Math.cos(seed)];
    const off = sub(point, eye);
    if (dot(off, off) > 170 * 170 || dot(off, forward) < -3) continue;
    put(point, radius, radius * (0.79 + 0.10 * Math.sin(seed)), [0.71, 0.83, 0.89], opacity, 0, seed * 0.21);
  }
  const projectiles = w.getUint32(44, true);
  for (let i = 0; i < projectiles; ++i) {
    const o = WIRE.PROJECTILES_AT + WIRE.PROJECTILE * i;
    const identity = w.getInt32(o, true), kind = w.getInt32(o + 4, true);
    let point = [w.getFloat64(o + 8, true), w.getFloat64(o + 16, true), w.getFloat64(o + 24, true)];
    const velocity = [w.getFloat64(o + 32, true), w.getFloat64(o + 40, true), w.getFloat64(o + 48, true)];
    const remaining = w.getFloat64(o + 56, true);
    const age = (kind === 2 ? 2.25 : 2.35) - remaining;
    const weight = 1 - age / 0.20;
    const flat = Math.hypot(velocity[0], velocity[2]);
    if (weight > 0 && ownView && local.weapon === kind && distance(sub(point, scale(velocity, age)), eye) < 6) {
      point = add(point, scale(ownLaunch, weight));
    } else if (weight > 0 && flat >= 0.0001) {
      const ax = velocity[0] / flat, az = velocity[2] / flat;
      point = add(point, [(az * 0.34 + ax * 1.10) * weight, -0.58 * weight, (az * 1.10 - ax * 0.34) * weight]);
    }
    if (distance(point, eye) > 215) continue;
    if (kind === 2) {
      const heading = unit(velocity);
      const beyond = Math.min(9, Math.max(0.08, age * Math.hypot(velocity[0], velocity[1], velocity[2])));
      const tail = add(point, scale(heading, -0.27));
      for (let k = 1; k < 10; ++k) {
        const fraction = k / 10;
        let trail = add(tail, scale(heading, -beyond * fraction));
        trail = add(trail, [0, 0.26 * fraction * fraction + 0.11 * Math.sin(age * 19 + k) * fraction, 0]);
        const radius = 0.12 + 0.60 * fraction;
        put(trail, radius, radius * 0.86, [0.22, 0.22, 0.23], 0.28 * (1 - fraction), 0, identity + k);
      }
      put(tail, 0.24, 0.23, [1, 0.48, 0.12], 0.78, 1);
    } else if (kind === 3) {
      const urgent = remaining < 0.65, cycle = urgent ? 8.7 : 3.25;
      const bright = 0.24 + 0.37 * (1 + Math.cos(age * TAU * cycle));
      put([point[0], point[1] + 0.095, point[2]], urgent ? 0.25 : 0.17, urgent ? 0.22 : 0.17, [1, urgent ? 0.23 : 0.64, 0.11], bright, 1);
    } else return null;
  }
  const explosions = w.getUint32(48, true);
  for (let i = 0; i < explosions; ++i) {
    const o = WIRE.EXPLOSIONS_AT + WIRE.EXPLOSION * i;
    const identity = w.getInt32(o, true), kind = w.getInt32(o + 4, true);
    const point = [w.getFloat64(o + 8, true), w.getFloat64(o + 16, true), w.getFloat64(o + 24, true)];
    const n0 = [w.getFloat64(o + 32, true), w.getFloat64(o + 40, true), w.getFloat64(o + 48, true)];
    const age = w.getFloat64(o + 56, true) + delay;
    const life = kind === 2 ? 1.60 : kind === 3 ? 1.40 : 1.85;
    if (distance(point, eye) > 230 || age >= life) continue;
    const normal = unit(n0);
    const side = unit(cross(normal, Math.abs(n0[2]) < 0.89 ? [0, 0, 1] : [1, 0, 0]));
    const along = unit(cross(normal, side));
    const strength = kind === 2 ? 1 : kind === 3 ? 0.78 : 0.92;
    const profile = kind === 2 ? 8.75 : kind === 3 ? 7.25 : 4;
    const random = patterns(identity);
    const center = add(point, scale(normal, 0.14));
    if (age < 0.26) {
      const t = age / 0.26, radius = (0.71 + 2.3 * Math.sqrt(t)) * strength;
      put(center, radius, radius * 0.86, [1, 0.31, 0.045], 0.74 * (1 - t), 1);
      put(add(center, [0, 0.29, 0]), radius * 0.65, radius * 0.70, [1, 0.69, 0.25], 0.93 * (1 - t) ** 2, 1);
    }
    if (age < 0.13) {
      const t = age / 0.13, radius = strength * (1.10 + t * 0.91);
      put(add(center, scale(normal, 0.27)), radius, radius, [1, 0.91, 0.65], 0.88 * (1 - t) ** 2, 1);
    }
    if (age < 0.48) {
      const t = age / 0.48, radius = profile * (0.16 + 0.99 * (1 - (1 - t) ** 2));
      put(add(center, scale(normal, 0.025)), radius, radius, [1, 0.59, 0.21], 0.56 * (1 - t) ** 2, 2, identity, side, along, 0.13 - t * 0.06);
    }
    for (let k = 0; k < 7; ++k) {
      const wait = 0.018 * k;
      if (age < wait) continue;
      const t = (age - wait) / (life - wait);
      const spread = strength * random[k].reach * (0.40 + 4.5 * Math.sqrt(t));
      let out = add(add(center, scale(side, Math.cos(random[k].angle) * spread)), scale(along, Math.sin(random[k].angle) * spread));
      out = add(add(out, scale(normal, 0.3 + t * 2.1)), [0, random[k].rise * (0.35 + t * 2.7), 0]);
      const radius = strength * random[k].size * (0.57 + 1.60 * Math.sqrt(t));
      put(out, radius, radius * 0.87, [0.18 + 0.10 * t, 0.155 + 0.09 * t, 0.136 + 0.08 * t], 0.55 * (1 - t) ** 1.35, 0, identity * 0.11 + k);
      if (age < 0.22) put(out, radius * 0.52, radius * 0.50, [1, 0.37, 0.10], 0.42 * (1 - age / 0.22), 1);
    }
    for (let k = 0; k < 13; ++k) {
      const pattern = random[k + 7];
      const lifetime = 0.35 + pattern.reach * 0.43;
      if (age >= lifetime) continue;
      const drift = strength * (6 + 9 * pattern.reach);
      let out = add(add(center, scale(side, drift * age * Math.cos(pattern.angle))), scale(along, drift * age * Math.sin(pattern.angle)));
      out = add(out, scale(normal, (0.9 + 2.2 * pattern.reach) * age));
      out = add(out, [0, pattern.rise * 4.8 * age - 6.7 * age * age, 0]);
      let speed = add(scale(side, Math.cos(pattern.angle) * drift), scale(along, Math.sin(pattern.angle) * drift));
      speed = add(add(speed, scale(normal, 0.9 + 2.2 * pattern.reach)), [0, pattern.rise * 4.8 - 13.4 * age, 0]);
      const direction = unit(speed);
      const brightness = 0.72 * (1 - age / lifetime) ** 1.3;
      const basisRight = unit(cross(direction, forward));
      put(out, 0.044 * pattern.size, (0.21 + age * 0.44) * pattern.size, [1, k % 2 ? 0.63 : 0.40, 0.14], brightness, 3, 0, basisRight, direction);
    }
  }
  if (!valid) return null;
  // std::stable_sort, far first.
  alpha.sort((a, b) => b.depth - a.depth);
  let index = 0;
  for (const s of alpha) rows.set(s.row, 16 * index++);
  for (const r of light) rows.set(r, 16 * index++);
  return { count: index, alphaCount: alpha.length };
}
void PLAYERS;
