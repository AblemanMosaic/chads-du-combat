// arena_smooth_snapshot (arena-smooth-native.cpp): players, cars, raiders and projectiles glide
// from the previous snapshot to the current one by alpha (0..1); the viewer's own yaw is the
// camera's heading. r214: the gliding is the Mosaic module chads-smooth (chads-smooth.hlir); this
// only hands it the two snapshots and takes the smoothed one back.
import { MosaicInstance, loadModule } from "../engine/mosaic.js";
import { WIRE_BYTES } from "../engine/world.js";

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
const shipped = await loadModule("chads-smooth");
const body = new MosaicInstance(shipped.module, shipped.meta);
export const smoothStats = { runs: 0, refused: 0, fuel: 0 };

export function smoothSnapshot(previous, current, alpha, heading, output) {
  const now = new Uint8Array(current, 0, WIRE_BYTES);
  body.data.setBigUint64(0, previous ? 1n : 0n, true);
  body.data.setFloat64(8, alpha, true);
  body.data.setFloat64(16, heading, true);
  body.bytes.set(now, 24);
  if (previous) body.bytes.set(new Uint8Array(previous, 0, WIRE_BYTES), 24 + WIRE_BYTES);
  const r = body.runLength(24 + WIRE_BYTES * (previous ? 2 : 1));
  ++smoothStats.runs;
  if (r.halt || r.length !== WIRE_BYTES) { ++smoothStats.refused; new Uint8Array(output).set(now); return output; }
  smoothStats.fuel = Number(r.used);
  new Uint8Array(output).set(body.outputView(WIRE_BYTES));
  return output;
}
