// r234: the watch camera's director. The rules are the sealed Mosaic module chads-director
// (windows/arena-native/chads-director.hlir), the one the Windows game runs; this file hands it
// the snapshot and the memory it answered last time, and reads the seat it picks. The page
// keeps the memory (the module keeps nothing between runs).
import { MosaicInstance } from "../engine/mosaic.js";
import { shipped } from "./shipped.js";
const files = await shipped("chads-director");
const rules = new MosaicInstance(files.module, files.meta);
export const directorStats = { runs: 0, cuts: 0 };
const INPUT = 10936, WIRE_AT = 64, WIRE = 10232, MEMORY_AT = 10296, MEMORY = 640, OUTPUT = 656;

// A new match: the memory starts empty.
export const memory = () => ({ rows: new Uint8Array(MEMORY), valid: false });

// One snapshot: wire the snapshot (an ArrayBuffer), watched the seat in view, eligible the seats
// that may be watched (bit per seat), since seconds since the last cut, dt seconds since the
// last call. Returns { seat, cut }.
export function pick(wire, mem, watched, eligible, since, dt) {
  const v = rules.data, b = rules.bytes;
  b.fill(0, 0, WIRE_AT);
  v.setBigUint64(0, 1n, true);
  v.setBigUint64(8, BigInt(watched), true);
  v.setBigUint64(16, BigInt((eligible >>> 0) & 0xFFFFF), true);
  v.setFloat64(24, since, true);
  v.setFloat64(32, dt, true);
  v.setBigUint64(40, mem.valid ? 1n : 0n, true);
  b.set(new Uint8Array(wire, 0, WIRE), WIRE_AT);
  b.set(mem.rows, MEMORY_AT);
  const r = rules.runLength(INPUT);
  ++directorStats.runs;
  if (r.halt || r.length !== OUTPUT) throw new Error(`director refused (${r.halt})`);
  const after = rules.bytes, o = new DataView(after.buffer, rules.outputBase);   // the run may have grown the memory
  mem.rows.set(after.subarray(rules.outputBase + 16, rules.outputBase + 16 + MEMORY));
  mem.valid = true;
  const seat = Number(o.getBigUint64(0, true)), cut = Number(o.getBigUint64(8, true)) === 1;
  if (cut) ++directorStats.cuts;
  return { seat: seat < 20 ? seat : watched, cut };
}
