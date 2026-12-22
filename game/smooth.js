// arena_smooth_snapshot (arena-smooth-native.cpp) on wire snapshot bytes: players, cars, raiders
// and projectiles glide from the previous snapshot to the current one by alpha (0..1); the
// viewer's own yaw is the camera's heading.
import { WIRE, PLAYERS } from "../engine/world.js";

const TAU = 6.283185307179586;
// std::remainder (IEEE): x - n*y with n the nearest integer to x/y (ties to even), exact. The
// product n*y is split (Veltkamp / Dekker) so the difference is computed without rounding.
function exactDifference(x, n, y) {
  if (n === 0) return x;
  const p = n * y;
  const c = 134217729 * y, yh = c - (c - y), yl = y - yh;
  const d = 134217729 * n, nh = d - (d - n), nl = n - nh;
  const err = ((nh * yh - p) + nh * yl + nl * yh) + nl * yl;
  return (x - p) - err;
}
export function remainder(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || y === 0) return NaN;
  y = Math.abs(y);
  let n = Math.round(x / y);
  let r = exactDifference(x, n, y);
  if (Math.abs(r) > y / 2) { n += Math.sign(r); r = exactDifference(x, n, y); }
  if (Math.abs(r) === y / 2 && n % 2 !== 0) { n += Math.sign(r); r = exactDifference(x, n, y); }
  return r === 0 ? (x < 0 || Object.is(x, -0) ? -0 : 0) : r;
}
const lerp = (a, b, t) => a + (b - a) * t;
const wrapped = (a, b, t, period) => a + remainder(b - a, period) * t;

function vehicleRows(old, cur, out, at, count, alpha) {
  for (let i = 0; i < count; ++i) {
    const o = at + WIRE.VEHICLE * i;
    if (old.getInt32(o + 4, true) <= 0 || cur.getInt32(o + 4, true) <= 0) continue;
    const dx = cur.getFloat64(o + 16, true) - old.getFloat64(o + 16, true);
    const dy = cur.getFloat64(o + 24, true) - old.getFloat64(o + 24, true);
    const dz = cur.getFloat64(o + 32, true) - old.getFloat64(o + 32, true);
    if (Math.hypot(dx, dy, dz) >= 7) continue;
    for (const k of [16, 24, 32]) out.setFloat64(o + k, lerp(old.getFloat64(o + k, true), cur.getFloat64(o + k, true), alpha), true);
    out.setFloat64(o + 40, wrapped(old.getFloat64(o + 40, true), cur.getFloat64(o + 40, true), alpha, TAU), true);
  }
}

export function smoothSnapshot(previous, current, alpha, heading, output) {
  new Uint8Array(output).set(new Uint8Array(current));
  const cur = new DataView(current), out = new DataView(output);
  if (previous) {
    const old = new DataView(previous);
    if (old.getUint32(8, true) === cur.getUint32(8, true)) {
      for (let i = 0; i < PLAYERS; ++i) {
        const o = WIRE.PLAYERS_AT + WIRE.PLAYER * i;
        if (!old.getUint32(o, true) || !cur.getUint32(o, true) || old.getInt32(o + 4, true) <= 0 || cur.getInt32(o + 4, true) <= 0
            || old.getInt32(o + 12, true) !== cur.getInt32(o + 12, true) || old.getInt32(o + 28, true) !== cur.getInt32(o + 28, true)
            || Math.hypot(cur.getFloat64(o + 48, true) - old.getFloat64(o + 48, true), cur.getFloat64(o + 56, true) - old.getFloat64(o + 56, true)) >= 9) continue;
        for (const k of [48, 56, 88]) out.setFloat64(o + k, lerp(old.getFloat64(o + k, true), cur.getFloat64(o + k, true), alpha), true);
        out.setFloat64(o + 64, wrapped(old.getFloat64(o + 64, true), cur.getFloat64(o + 64, true), alpha, TAU), true);
        if (old.getInt32(o + 16, true) === cur.getInt32(o + 16, true)) {
          let phase = wrapped(old.getFloat64(o + 96, true), cur.getFloat64(o + 96, true), alpha, 1) % 1;
          if (phase < 0) phase += 1;
          out.setFloat64(o + 96, phase, true);
        }
      }
      if (old.getUint32(24, true) === cur.getUint32(24, true)) vehicleRows(old, cur, out, WIRE.VEHICLES_AT, cur.getUint32(24, true), alpha);
      if (old.getUint32(32, true) === cur.getUint32(32, true)) vehicleRows(old, cur, out, WIRE.RAIDERS_AT, cur.getUint32(32, true), alpha);
      const n = cur.getUint32(44, true), m = Math.min(old.getUint32(44, true), 12);
      for (let i = 0; i < n; ++i) {
        const o = WIRE.PROJECTILES_AT + WIRE.PROJECTILE * i;
        const id = cur.getInt32(o, true);
        for (let j = 0; j < m; ++j) {
          const p = WIRE.PROJECTILES_AT + WIRE.PROJECTILE * j;
          if (old.getInt32(p, true) !== id) continue;
          for (const k of [8, 16, 24]) out.setFloat64(o + k, lerp(old.getFloat64(p + k, true), cur.getFloat64(o + k, true), alpha), true);
          out.setFloat64(o + 56, lerp(old.getFloat64(p + 56, true), cur.getFloat64(o + 56, true), alpha), true);
          break;
        }
      }
    }
  }
  const slot = cur.getUint32(4, true);
  if (cur.getUint32(WIRE.PLAYERS_AT + WIRE.PLAYER * slot, true)) out.setFloat64(WIRE.PLAYERS_AT + WIRE.PLAYER * slot + 64, heading, true);
  return output;
}
