// arena_fx_sprites: the effect sprites of a wire snapshot - jetpack smoke and rocket puffs,
// rockets and their trails, grenades, explosions (flash, ring, smoke, sparks) - as
// ArenaSpriteBatch rows (16 floats each; the first alphaCount premultiplied-alpha sprites sorted
// far to near, then the additive ones). r215: the rules are the Mosaic module chads-fx
// (chads-fx.hlir), the same body the Windows game runs; this hands it the snapshot and the
// camera and narrows its rows to 32-bit floats.
import { MosaicInstance, loadModule } from "../engine/mosaic.js";
import { WIRE_BYTES } from "../engine/world.js";

const shipped = await loadModule("chads-fx");
const body = new MosaicInstance(shipped.module, shipped.meta);
export const fxStats = { runs: 0, refused: 0, fuel: 0 };

export function fxSprites(wire, eye, yaw, pitch, delay, rows /* Float32Array(768*16) */) {
  const v = body.data;
  v.setFloat64(0, eye[0], true); v.setFloat64(8, eye[1], true); v.setFloat64(16, eye[2], true);
  v.setFloat64(24, yaw, true); v.setFloat64(32, pitch, true); v.setFloat64(40, delay, true);
  body.bytes.set(new Uint8Array(wire, 0, WIRE_BYTES), 48);
  const r = body.runLength(48 + WIRE_BYTES);
  ++fxStats.runs;
  fxStats.fuel = Number(r.used);
  if (r.halt || r.length < 24) { ++fxStats.refused; return null; }
  const o = new DataView(body.bytes.buffer, body.outputBase, r.length);
  const count = Number(o.getBigUint64(8, true)), alphaCount = Number(o.getBigUint64(16, true));
  if (o.getBigUint64(0, true) !== 0n || r.length !== 24 + 128 * count) { ++fxStats.refused; return null; }
  for (let i = 0, n = 16 * count; i < n; ++i) rows[i] = o.getFloat64(24 + 8 * i, true);
  return { count, alphaCount };
}

// The sound synthesis (audio.js) draws its noise from the same generator, still in JavaScript.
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
