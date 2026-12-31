// r247: the practice range. The targets' ways, when a run begins and ends, its count and the best
// run kept are the sealed Mosaic module chads-range (windows/arena-native/chads-range.hlir), the
// one the Windows game runs; this file hands it the match frame's numbers and gives the match
// what it answers (engine.js runs it before each tick, a replay's too).
import { MosaicInstance, Words } from "./mosaic.js";
import { shipped } from "../game/shipped.js";
const files = await shipped("chads-range");
const body = new MosaicInstance(files.module, files.meta);
const STATE = 128, POSE = 4688;
function run(length, answers) {
  const r = body.runLength(length);
  if (r.halt || r.length !== answers) throw new Error(`range rules refused (${r.halt})`);
  return new DataView(body.bytes.buffer, body.outputBase, r.length);
}
export const place = () => { body.data.setBigUint64(0, 3n, true); const o = run(8, 24); return { map: Number(o.getBigUint64(0, true)), targets: Number(o.getBigUint64(8, true)), mode: Number(o.getBigUint64(16, true)) }; };
export const TARGETS = place().targets;
export const TARGET_SEATS = (2 << TARGETS) - 2;      // seats 1..6
// The best run kept (a word, 0 none) and a run just over.
export function best(kept, down, accuracy) {
  [2, Number.isSafeInteger(kept) && kept >= 0 ? kept : 0, down, accuracy].forEach((x, i) => body.data.setBigUint64(8 * i, BigInt(x), true));
  const o = run(32, 32), n = (k) => Number(o.getBigUint64(8 * k, true));
  return { kept: n(0), fresh: n(1) === 1, down: n(2), accuracy: n(3) };
}
export class Range {
  constructor() { this.state = new Uint8Array(STATE); this.words = new Words(1024); this.now = { state: 0, down: 0, accuracy: 101, left: 60, runs: 0 }; }
  // Before a tick: the commands for the match (89 numbers, 90 places, 63 controls) and their ops.
  before(frame) {
    const f = new DataView(frame.buffer, frame.byteOffset, frame.byteLength), v = body.data;
    const alive = (s) => (f.getUint32(64 + 104 * s, true) !== 0 && f.getInt32(68 + 104 * s, true) > 0 ? 1n : 0n);
    v.setBigUint64(0, 1n, true);
    body.bytes.set(this.state, 8);
    const mine = [f.getUint32(4448, true), f.getUint32(4528, true), f.getUint32(64 + 24, true), f.getUint32(64 + 28, true)];
    v.setBigUint64(136, alive(0), true);
    mine.forEach((x, i) => v.setBigUint64(144 + 8 * i, BigInt(x), true));
    for (let t = 1; t <= TARGETS; ++t) {
      const at = 176 + 24 * (t - 1);
      v.setBigUint64(at, alive(t), true);
      v.setFloat64(at + 8, f.getFloat64(POSE + 72 * t, true), true);
      v.setFloat64(at + 16, f.getFloat64(POSE + 72 * t + 16, true), true);
    }
    const o = run(320, 712), n = (k) => Number(o.getBigUint64(8 * k, true));
    this.state = new Uint8Array(o.buffer.slice(o.byteOffset, o.byteOffset + STATE));
    this.now = { state: n(1), down: n(5), accuracy: n(17), left: n(18), runs: n(14) };
    const w = this.words.reset(), plan = [];
    if (n(16)) { w.w(89).w(0).w(0).w(mine[3]).w(mine[0]).w(mine[1]).w(f.getUint32(4608, true)).w(8); plan.push(89); }
    for (let s = 0; s <= TARGETS; ++s) if ((n(19) >>> s) & 1) {
      const at = 160 + 24 * s;
      w.w(90).w(s).f(o.getFloat64(at, true)).f(o.getFloat64(at + 8, true)).f(o.getFloat64(at + 16, true)); plan.push(90);
    }
    for (let t = 1; t <= TARGETS; ++t) { w.w(63).w(t).bytes(new Uint8Array(o.buffer, o.byteOffset + 328 + 64 * (t - 1), 64)); plan.push(63); }
    return { bytes: w.view8().slice(), plan };
  }
  checkpoint() { return { state: this.state.slice(), now: this.now }; }
  restore(c) { this.state = c.state.slice(); this.now = c.now; }
}
