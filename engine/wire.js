// The native LAN wire (arena-net-native.cpp, namespace wire, protocol cgpn-ffa-13) in JS:
//   canonical(snapshot)  -> the nine sections of little-endian fixed-point rows (wire::canonical)
//   delta(now, base)     -> the payload: each section XORed with the last one sent and run-length
//                           coded (wire::delta; base null: a key frame)
//   undelta(payload, b)  -> the sections back (wire::undelta)
//   frame(kind, payload) -> 0xC7, kind, 16-bit length, payload (wire::frame)
//   snapshotOf(sections) -> the ArenaWireSnapshot a native client holds: wire::json then
//                           parse_snapshot, which read every value back to the same double
//   controlPacket / parseControls -> the client's control line (control_packet, parse_input)
// Snapshots are ArenaWireSnapshot bytes (10,232), the layout engine/world.js writes.
import { WIRE_BYTES, PLAYERS } from "./world.js";

export const PROTOCOL = "cgpn-ffa-13";
export const MARK = 0xC7, FRAME_SNAPSHOT = 1, FRAME_NOTICE = 2, FRAME_REPLAY = 3;
export const MAX_MESSAGE = 32768;
export const ROW_SIZES = [0, 42, 17, 17, 15, 12, 19, 25, 22];
const IDENTIFIED = [false, false, false, false, false, true, false, true, true];
const POSITION = 1024, TIME = 1024, PHASE = 65536, FUEL = 256, SPEED = 256, NORMAL = 16384;
const ANGLE_SCALE = 65536.0 / 6.283185307179586, ANGLE_UNIT = 6.283185307179586 / 65536.0;
const PI = 3.141592653589793, PITCH = 1.04719755119659774615;

// A growable little-endian byte writer (std::string out + put()).
class Out {
  constructor(n = 256) { this.b = new Uint8Array(n); this.n = 0; }
  room(k) { if (this.n + k > this.b.length) { const g = new Uint8Array(Math.max(this.b.length * 2, this.n + k)); g.set(this.b.subarray(0, this.n)); this.b = g; } }
  put(value, bytes) {           // value: a JS integer (two's complement bytes for negatives)
    this.room(bytes);
    let v = value;
    for (let k = 0; k < bytes; ++k) {
      this.b[this.n++] = ((v % 256) + 256) % 256;
      v = Math.floor(v / 256);
    }
  }
  bytes(u8) { this.room(u8.length); this.b.set(u8, this.n); this.n += u8.length; }
  done() { return this.b.slice(0, this.n); }
}
const trunc = (value, scale) => Math.trunc(value * scale);       // static_cast<int64_t>
const angle = (value) => Math.min(32767, Math.max(-32767, Math.trunc(value * ANGLE_SCALE)));
const putPosition = (o, value) => o.put(trunc(value, POSITION), 3);
const get = (b, at, n) => { let v = 0; for (let k = 0; k < n; ++k) v += b[at + k] * 2 ** (8 * k); return v; };
const signed = (b, at, n) => { const v = get(b, at, n), s = 2 ** (8 * n - 1); return v >= s ? v - 2 * s : v; };
const getPosition = (b, at) => signed(b, at, 3) / POSITION;

// wire::canonical(ArenaWireSnapshot) -> Uint8Array[9]
export function canonical(wire) {
  const w = new DataView(wire instanceof ArrayBuffer ? wire : wire.buffer, wire.byteOffset || 0, WIRE_BYTES);
  const out = Array.from({ length: 9 }, () => new Out());
  const h = out[0];
  let present = 0;
  for (let slot = 0; slot < PLAYERS; ++slot) if (w.getUint32(64 + 128 * slot, true)) present |= 1 << slot;
  const smokeCount = w.getUint32(36, true);
  const clock = smokeCount ? (((w.getUint32(3792, true) & 0x3FFFFFFF) >>> 2) + w.getInt32(3792 + 16, true)) >>> 0 : 0;
  h.put(w.getUint32(0, true), 1); h.put(w.getUint32(4, true), 1); h.put(w.getUint32(8, true), 4);
  h.put(w.getUint32(12, true), 4); h.put(w.getInt32(20, true), 1);
  h.put(w.getInt32(16, true), 1); h.put(w.getUint32(52, true), 1);
  h.put(w.getInt32(56, true), 1); h.put(w.getInt32(60, true), 1);
  h.put(present, 3);
  for (const at of [24, 32, 28, 36, 40, 44, 48]) h.put(w.getUint32(at, true), 1);   // vehicles, raiders, infantry, smoke, effects, projectiles, explosions
  h.put(clock, 4);
  h.put(w.getUint32(10224, true), 3);
  for (let slot = 0; slot < PLAYERS; ++slot) {
    const o = 64 + 128 * slot;
    if (!w.getUint32(o, true)) continue;
    const r = out[1];
    putPosition(r, w.getFloat64(o + 48, true)); putPosition(r, w.getFloat64(o + 56, true)); putPosition(r, w.getFloat64(o + 88, true));
    r.put(angle(w.getFloat64(o + 64, true)), 2); r.put(angle(w.getFloat64(o + 72, true)), 2);
    r.put(w.getInt32(o + 4, true), 1); r.put(w.getInt32(o + 8, true), 1);
    r.put(w.getUint32(o + 12, true), 4); r.put(trunc(w.getFloat64(o + 80, true), TIME), 2);
    r.put((w.getUint32(o + 32, true) ? 1 : 0) | (w.getUint32(o + 36, true) ? 2 : 0) | (w.getUint32(o + 40, true) ? 4 : 0), 1);
    r.put(w.getInt32(o + 16, true), 1); r.put(trunc(w.getFloat64(o + 96, true), PHASE), 2);
    r.put(trunc(w.getFloat64(o + 104, true), FUEL), 2); r.put(w.getInt32(o + 20, true), 1);
    r.put(w.getInt32(o + 24, true), 1); r.put(w.getInt32(o + 28, true), 1);
    r.put(w.getUint32(o + 112, true), 4); r.put(w.getUint32(o + 116, true), 4); r.put(w.getUint32(o + 120, true), 4);
  }
  const car = (r, o) => {
    r.put(w.getInt32(o, true), 1);
    putPosition(r, w.getFloat64(o + 16, true)); putPosition(r, w.getFloat64(o + 24, true)); putPosition(r, w.getFloat64(o + 32, true));
    r.put(angle(w.getFloat64(o + 40, true)), 2); r.put(trunc(w.getFloat64(o + 48, true), SPEED), 2);
    r.put(w.getInt32(o + 4, true), 2); r.put(w.getInt32(o + 8, true), 1);
  };
  for (let k = 0; k < w.getUint32(24, true); ++k) car(out[2], 2624 + 56 * k);
  for (let k = 0; k < w.getUint32(32, true); ++k) car(out[3], 3240 + 56 * k);
  for (let k = 0; k < w.getUint32(28, true); ++k) {
    const o = 3408 + 48 * k, r = out[4];
    putPosition(r, w.getFloat64(o + 8, true)); putPosition(r, w.getFloat64(o + 16, true)); putPosition(r, w.getFloat64(o + 24, true));
    r.put(angle(w.getFloat64(o + 32, true)), 2); r.put(w.getInt32(o, true), 1);
    r.put(w.getInt32(o + 4, true), 1); r.put(trunc(w.getFloat64(o + 40, true), PHASE), 2);
  }
  for (let k = 0; k < smokeCount; ++k) {
    const o = 3792 + 20 * k, r = out[5];
    r.put(w.getUint32(o, true), 4); r.put(w.getInt32(o + 4, true), 2); r.put(w.getInt32(o + 8, true), 2); r.put(w.getInt32(o + 12, true), 2);
    r.put(((clock - (w.getInt32(o + 16, true) >>> 0)) >>> 0) & 0xFFFF, 2);
  }
  for (let k = 0; k < w.getUint32(40, true); ++k) {
    const o = 7792 + 56 * k, r = out[6];
    r.put(w.getInt32(o, true), 1);
    for (let a = 0; a < 6; ++a) putPosition(r, w.getFloat64(o + 8 + 8 * a, true));
  }
  for (let k = 0; k < w.getUint32(44, true); ++k) {
    const o = 8688 + 64 * k, r = out[7];
    r.put(w.getInt32(o, true), 4); r.put(w.getInt32(o + 4, true), 1);
    for (let a = 0; a < 6; ++a) putPosition(r, w.getFloat64(o + 8 + 8 * a, true));
    r.put(trunc(w.getFloat64(o + 56, true), TIME), 2);
  }
  for (let k = 0; k < w.getUint32(48, true); ++k) {
    const o = 9456 + 64 * k, r = out[8];
    r.put(w.getInt32(o, true), 4); r.put(w.getInt32(o + 4, true), 1);
    for (let a = 0; a < 3; ++a) putPosition(r, w.getFloat64(o + 8 + 8 * a, true));
    for (let a = 0; a < 3; ++a) r.put(trunc(w.getFloat64(o + 32 + 8 * a, true), NORMAL), 2);
    r.put(trunc(w.getFloat64(o + 56, true), TIME), 2);
  }
  return out.map((o) => o.done());
}

function runLength(data, out) {
  const n = data.length;
  const zeroRun = (k) => data[k] === 0 && (k + 1 === n || data[k + 1] === 0);
  let i = 0;
  while (i < n) {
    let j = i;
    if (zeroRun(i)) {
      while (j < n && data[j] === 0 && j - i < 128) ++j;
      out.put(0x7F + (j - i), 1);
    } else {
      while (j < n && j - i < 128 && !zeroRun(j)) ++j;
      out.put(j - i - 1, 1);
      out.bytes(data.subarray(i, j));
    }
    i = j;
  }
}
function skipFor(index, section, base) {
  if (!IDENTIFIED[index] || !section.length || !base.length) return 0;
  const size = ROW_SIZES[index];
  for (let row = 0; row < Math.min(255, Math.floor(base.length / size)); ++row) {
    const at = row * size;
    // std::string::compare(pos, 4, other, 0, 4): a row shorter than 4 bytes cannot be (rows are >= 12)
    if (base[at] === section[0] && base[at + 1] === section[1] && base[at + 2] === section[2] && base[at + 3] === section[3]) return row;
  }
  return 0;
}
// wire::delta
export function delta(now, base) {
  const out = new Out(2048);
  out.put(base ? 1 : 0, 1);
  const empty = new Uint8Array(0);
  for (let index = 0; index < 9; ++index) {
    const section = now[index], previous = base ? base[index] : empty;
    const skip = skipFor(index, section, previous);
    const offset = skip * ROW_SIZES[index];
    const mixed = section.slice();
    for (let k = 0; k < mixed.length && offset + k < previous.length; ++k) mixed[k] ^= previous[offset + k];
    out.put(section.length, 2);
    out.put(skip, 1);
    runLength(mixed, out);
  }
  return out.done();
}
// wire::undelta: the sections, or null when the payload is refused.
export function undelta(payload, base) {
  if (!payload.length || payload[0] > 1 || (payload[0] === 1 && !base)) return null;
  const keyed = payload[0] === 1;
  let at = 1;
  const out = [], empty = new Uint8Array(0);
  for (let index = 0; index < 9; ++index) {
    if (at + 3 > payload.length) return null;
    const length = get(payload, at, 2), skip = payload[at + 2];
    at += 3;
    const previous = keyed ? base[index] : empty;
    const offset = skip * ROW_SIZES[index];
    if (skip && (!IDENTIFIED[index] || offset > previous.length)) return null;
    const mixed = new Uint8Array(length);
    let filled = 0;
    while (filled < length) {
      if (at >= payload.length) return null;
      const token = payload[at++];
      if (token >= 0x80) filled += token - 0x7F;
      else {
        if (at + token + 1 > payload.length) return null;
        if (filled + token + 1 > length) return null;
        mixed.set(payload.subarray(at, at + token + 1), filled);
        at += token + 1; filled += token + 1;
      }
    }
    if (filled !== length) return null;
    for (let k = 0; k < mixed.length && offset + k < previous.length; ++k) mixed[k] ^= previous[offset + k];
    out.push(mixed);
  }
  return at === payload.length ? out : null;
}
export function frame(kind, payload) {
  const out = new Uint8Array(4 + payload.length);
  out[0] = MARK; out[1] = kind; out[2] = payload.length & 255; out[3] = payload.length >>> 8;
  out.set(payload, 4);
  return out;
}
// The whole frames at the start of a buffer: [{kind, payload}], the rest, or null (incompatible).
export function frames(buffer) {
  const found = [];
  let at = 0;
  while (buffer.length - at >= 4) {
    const kind = buffer[at + 1], size = buffer[at + 2] | (buffer[at + 3] << 8);
    if (buffer[at] !== MARK || (kind !== FRAME_SNAPSHOT && kind !== FRAME_NOTICE && kind !== FRAME_REPLAY) || size >= MAX_MESSAGE) return null;
    if (buffer.length - at - 4 < size) break;
    found.push({ kind, payload: buffer.subarray(at + 4, at + 4 + size) });
    at += 4 + size;
  }
  return { found, rest: buffer.subarray(at) };
}
// wire::pack (the check's form: each section behind a 16-bit length)
export function pack(sections) {
  const out = new Out(4096);
  for (const s of sections) { out.put(s.length, 2); out.bytes(s); }
  return out.done();
}

// wire::json then parse_snapshot, as one step: the ArenaWireSnapshot a native client holds after
// reading these sections. Every value is the double the native text would read back (to_chars is
// shortest round-trip, from_chars exact), so the arithmetic here is the same. Returns null when
// wire::json or parse_snapshot would refuse (the client then drops the link); the checks are the
// ones that a host's own snapshot could fail.
export function snapshotOf(sections, out = new ArrayBuffer(WIRE_BYTES)) {
  const h = sections[0];
  if (sections.length !== 9 || h.length !== 32) return null;
  const map = h[0], slot = h[1], present = get(h, 15, 3), clock = get(h, 25, 4), bots = get(h, 29, 3);
  if (map > 6 || present >= 2 ** PLAYERS || bots >= 2 ** PLAYERS) return null;
  const counts = [];
  for (let k = 0; k < 7; ++k) counts.push(h[18 + k]);
  let players = 0;
  for (let k = 0; k < PLAYERS; ++k) players += (present >>> k) & 1;
  if (sections[1].length !== players * ROW_SIZES[1]) return null;
  for (let k = 0; k < 7; ++k) if (sections[2 + k].length !== counts[k] * ROW_SIZES[2 + k]) return null;
  const w = new DataView(out);
  new Uint8Array(out).fill(0);
  if (slot >= PLAYERS || !((present >>> slot) & 1)) return null;
  w.setUint32(0, map, true); w.setUint32(4, slot, true);
  const round = get(h, 2, 4);
  if (round < 1 || round > 1073741824) return null;
  w.setUint32(8, round, true);
  w.setUint32(12, get(h, 6, 4), true); w.setInt32(20, h[10], true);
  w.setInt32(16, signed(h, 11, 1), true);
  w.setUint32(52, h[12], true);
  w.setInt32(56, h[13], true); w.setInt32(60, h[14], true);
  w.setUint32(10224, bots, true);
  let at = 0;
  const r = sections[1];
  for (let k = 0; k < PLAYERS; ++k) {
    if (!((present >>> k) & 1)) continue;
    const o = 64 + 128 * k, flags = r[at + 21];
    w.setUint32(o, 1, true);
    w.setFloat64(o + 48, getPosition(r, at), true);
    w.setFloat64(o + 56, getPosition(r, at + 3), true);
    w.setFloat64(o + 64, signed(r, at + 9, 2) * ANGLE_UNIT, true);
    w.setFloat64(o + 72, signed(r, at + 11, 2) * ANGLE_UNIT, true);
    w.setInt32(o + 4, r[at + 13], true);
    w.setInt32(o + 8, r[at + 14], true);
    w.setInt32(o + 12, get(r, at + 15, 4), true);
    w.setFloat64(o + 80, get(r, at + 19, 2) / TIME, true);
    w.setUint32(o + 32, flags & 1 ? 1 : 0, true);
    w.setUint32(o + 36, flags & 2 ? 1 : 0, true);
    w.setFloat64(o + 88, getPosition(r, at + 6), true);
    w.setInt32(o + 16, r[at + 22], true);
    w.setFloat64(o + 96, get(r, at + 23, 2) / PHASE, true);
    w.setFloat64(o + 104, get(r, at + 25, 2) / FUEL, true);
    w.setInt32(o + 20, r[at + 27], true);
    w.setInt32(o + 24, r[at + 28], true);
    w.setInt32(o + 28, signed(r, at + 29, 1), true);
    w.setUint32(o + 40, flags & 4 ? 1 : 0, true);
    w.setInt32(o + 112, get(r, at + 30, 4), true);
    w.setInt32(o + 116, get(r, at + 34, 4), true);
    w.setInt32(o + 120, get(r, at + 38, 4), true);
    at += ROW_SIZES[1];
  }
  w.setUint32(36, counts[3], true);
  for (let k = 0, s = sections[5]; k < counts[3]; ++k) {
    const o = 3792 + 20 * k, a = 12 * k;
    w.setUint32(o, get(s, a, 4), true);
    w.setInt32(o + 4, signed(s, a + 4, 2), true); w.setInt32(o + 8, signed(s, a + 6, 2), true); w.setInt32(o + 12, signed(s, a + 8, 2), true);
    w.setInt32(o + 16, ((clock - get(s, a + 10, 2)) >>> 0) & 0xFFFF, true);
  }
  const cars = (s, count, base) => {
    for (let k = 0; k < count; ++k) {
      const o = base + 56 * k, a = 17 * k;
      w.setInt32(o, s[a], true);
      w.setFloat64(o + 16, getPosition(s, a + 1), true); w.setFloat64(o + 24, getPosition(s, a + 4), true); w.setFloat64(o + 32, getPosition(s, a + 7), true);
      w.setFloat64(o + 40, signed(s, a + 10, 2) * ANGLE_UNIT, true);
      w.setFloat64(o + 48, signed(s, a + 12, 2) / SPEED, true);
      w.setInt32(o + 4, get(s, a + 14, 2), true);
      w.setInt32(o + 8, signed(s, a + 16, 1), true);
    }
  };
  w.setUint32(24, counts[0], true); cars(sections[2], counts[0], 2624);
  w.setUint32(32, counts[1], true); cars(sections[3], counts[1], 3240);
  w.setUint32(28, counts[2], true);
  for (let k = 0, s = sections[4]; k < counts[2]; ++k) {
    const o = 3408 + 48 * k, a = 15 * k;
    w.setFloat64(o + 8, getPosition(s, a), true); w.setFloat64(o + 16, getPosition(s, a + 3), true); w.setFloat64(o + 24, getPosition(s, a + 6), true);
    w.setFloat64(o + 32, signed(s, a + 9, 2) * ANGLE_UNIT, true);
    w.setInt32(o, s[a + 11], true); w.setInt32(o + 4, s[a + 12], true);
    w.setFloat64(o + 40, get(s, a + 13, 2) / PHASE, true);
  }
  w.setUint32(40, counts[4], true);
  for (let k = 0, s = sections[6]; k < counts[4]; ++k) {
    const o = 7792 + 56 * k, a = 19 * k;
    w.setInt32(o, s[a], true);
    for (let x = 0; x < 6; ++x) w.setFloat64(o + 8 + 8 * x, getPosition(s, a + 1 + 3 * x), true);
  }
  w.setUint32(44, counts[5], true);
  for (let k = 0, s = sections[7]; k < counts[5]; ++k) {
    const o = 8688 + 64 * k, a = 25 * k;
    w.setInt32(o, get(s, a, 4), true); w.setInt32(o + 4, s[a + 4], true);
    for (let x = 0; x < 6; ++x) w.setFloat64(o + 8 + 8 * x, getPosition(s, a + 5 + 3 * x), true);
    w.setFloat64(o + 56, get(s, a + 23, 2) / TIME, true);
  }
  w.setUint32(48, counts[6], true);
  for (let k = 0, s = sections[8]; k < counts[6]; ++k) {
    const o = 9456 + 64 * k, a = 22 * k;
    w.setInt32(o, get(s, a, 4), true); w.setInt32(o + 4, s[a + 4], true);
    for (let x = 0; x < 3; ++x) w.setFloat64(o + 8 + 8 * x, getPosition(s, a + 5 + 3 * x), true);
    for (let x = 0; x < 3; ++x) w.setFloat64(o + 32 + 8 * x, signed(s, a + 14 + 2 * x, 2) / NORMAL, true);
    w.setFloat64(o + 56, get(s, a + 20, 2) / TIME, true);
  }
  return out;
}

// control_packet: the client's controls as the native JSON line (numbers as the shortest text
// that reads back the same, as std::to_chars writes them).
export function controlPacket(c) {
  const v = new DataView(c.buffer, c.byteOffset, 64);
  const yaw = v.getFloat64(8, true), pitch = v.getFloat64(16, true);
  const ints = [v.getInt32(0, true), v.getInt32(4, true)];
  const fire = v.getUint32(24, true), sprint = v.getUint32(28, true), jump = v.getUint32(32, true);
  const steer = v.getInt32(36, true), weapon = v.getInt32(40, true);
  const use = v.getUint32(44, true), reload = v.getUint32(48, true), press = v.getUint32(52, true);
  const travelTo = v.getInt32(56, true), travelPress = v.getUint32(60, true);
  if (ints.some((x) => x < -1 || x > 1) || !Number.isFinite(yaw) || yaw < -PI || yaw > PI || !Number.isFinite(pitch)
      || pitch < -PITCH || pitch > PITCH || fire > 1 || sprint > 1 || jump > 1 || steer < -1 || steer > 1 || weapon < -1 || weapon > 4
      || travelTo < -1 || travelTo > 16 + PLAYERS - 1 || (travelTo > 3 && travelTo < 16)
      || use >= 0x80000000 || reload >= 0x80000000 || press >= 0x80000000 || travelPress >= 0x80000000) return null;
  const real = (x) => (Object.is(x, -0) ? "-0" : String(x));
  return `{"protocol":"${PROTOCOL}","input":[${ints[0]},${ints[1]},${real(yaw)},${real(pitch)},${fire ? "true" : "false"},${sprint ? "true" : "false"},${jump ? "true" : "false"},${steer},${weapon},${use},${reload},${press},${travelTo},${travelPress}]}\n`;
}
// parse_input: a line (without its newline) -> ArenaMatchControls bytes (64), or null.
export function parseControls(line) {
  let body;
  try { body = JSON.parse(line); } catch { return null; }
  if (!body || body.protocol !== PROTOCOL || !Array.isArray(body.input) || body.input.length !== 14) return null;
  const [f, r, yaw, pitch, fire, sprint, jump, steer, weapon, use, reload, press, travelTo, travelPress] = body.input;
  const int = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
  if (!int(f, -1, 1) || !int(r, -1, 1) || typeof yaw !== "number" || yaw < -PI || yaw > PI || typeof pitch !== "number"
      || pitch < -PITCH || pitch > PITCH || typeof fire !== "boolean" || typeof sprint !== "boolean" || typeof jump !== "boolean"
      || !int(steer, -1, 1) || !int(weapon, -1, 4) || !int(use, 0, 0x7fffffff) || !int(reload, 0, 0x7fffffff)
      || !int(press, 0, 0x7fffffff) || !int(travelTo, -1, 16 + PLAYERS - 1) || (travelTo > 3 && travelTo < 16)
      || !int(travelPress, 0, 0x7fffffff)) return null;
  const b = new Uint8Array(64), v = new DataView(b.buffer);
  v.setInt32(0, f, true); v.setInt32(4, r, true); v.setFloat64(8, yaw, true); v.setFloat64(16, pitch, true);
  v.setUint32(24, fire ? 1 : 0, true); v.setUint32(28, sprint ? 1 : 0, true); v.setUint32(32, jump ? 1 : 0, true);
  v.setInt32(36, steer, true); v.setInt32(40, weapon, true); v.setUint32(44, use, true); v.setUint32(48, reload, true);
  v.setUint32(52, press, true); v.setInt32(56, travelTo, true); v.setUint32(60, travelPress, true);
  return b;
}

export async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
