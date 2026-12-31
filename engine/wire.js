// The native LAN wire (arena-net-native.cpp, namespace wire, protocol cgpn-ffa-13) for the browser.
// From r214 the codec itself is the sealed Mosaic module chads-wire
// (windows/arena-native/chads-wire.hlir -> site/modules/chads-wire.wasm); this file packs its
// input, runs it and hands back its answer:
//   canonical(snapshot)  -> the nine sections of little-endian fixed-point rows (wire::canonical)
//   delta(now, base)     -> the payload: each section XORed with the last one sent and run-length
//                           coded (wire::delta; base null: a key frame)
//   undelta(payload, b)  -> the sections back (wire::undelta), or null when refused
//   snapshotOf(sections) -> the ArenaWireSnapshot a native client holds (wire::json then
//                           parse_snapshot), or null when refused
// Still JavaScript here: frame / frames / pack (byte moves), controlPacket / parseControls (the
// control line is text and JSON), sha256Hex (the platform's digest).
// Snapshots are ArenaWireSnapshot bytes (10,232), the layout engine/world.js writes.
// The module is loaded by this file itself, from ../modules beside it: read from disk in Node,
// fetched on the page (a top-level await), and read with a synchronous request in a browser
// worker, so that the worker's first message cannot arrive before its handler is set.
import { WIRE_BYTES, PLAYERS } from "./world.js";
import { MosaicInstance } from "./mosaic.js";
import * as session from "./session.js";

export const PROTOCOL = "cgpn-ffa-13";
export const MARK = 0xC7, FRAME_SNAPSHOT = 1, FRAME_NOTICE = 2, FRAME_REPLAY = 3, FRAME_MAP = 4, FRAME_TALK = 5;      // r244: 4, a piece of the host's own map; r247: 5, a message or a welcome (chads-talk)
export const MAX_MESSAGE = 32768;
export const ROW_SIZES = [0, 42, 17, 17, 15, 12, 19, 25, 22];
const PI = 3.141592653589793, PITCH = 1.04719755119659774615;

async function loadBody() {
  const wasm = new URL("../modules/chads-wire.wasm", import.meta.url), meta = new URL("../modules/chads-wire.json", import.meta.url);
  if (wasm.protocol === "file:" && typeof process !== "undefined" && process.versions && process.versions.node) {
    const fs = process.getBuiltinModule ? process.getBuiltinModule("fs") : await import("node:fs");
    return new MosaicInstance(new WebAssembly.Module(fs.readFileSync(wasm)), JSON.parse(fs.readFileSync(meta, "utf8")));
  }
  if (typeof document === "undefined" && typeof XMLHttpRequest !== "undefined") {     // a browser worker
    const get = (url, type) => {
      const x = new XMLHttpRequest();
      x.open("GET", url, false); x.responseType = type; x.send();
      if (x.status !== 200 && x.status !== 0) throw new Error("chads-wire: " + url + " " + x.status);
      return x.response;
    };
    return new MosaicInstance(new WebAssembly.Module(get(wasm, "arraybuffer")), JSON.parse(get(meta, "text")));
  }
  const [w, m] = await Promise.all([fetch(wasm), fetch(meta)]);
  if (!w.ok || !m.ok) throw new Error("chads-wire: the module could not be fetched");
  return new MosaicInstance(await WebAssembly.compile(await w.arrayBuffer()), await m.json());
}
const body = await loadBody();
const OUT = body.outputBase + 8;          // the answer follows the 8-byte status word
const SECTION_MOST = 65535;               // a section's length crosses as 16 bits
const PAYLOAD_MOST = 1 + 9 * (3 + 2 * SECTION_MOST);   // no longer payload decodes (see undelta)

function command(op, flag) {
  const d = body.data;
  d.setUint32(0, op, true); d.setUint32(4, 0, true); d.setUint32(8, flag, true); d.setUint32(12, 0, true);
}
// Nine sections into the module's input at `at`, each behind its 16-bit length; returns the end.
function putSections(at, sections) {
  const b = body.bytes;
  for (let index = 0; index < 9; ++index) {
    const s = sections[index], n = s.length;
    if (n > SECTION_MOST) throw new RangeError("wire: a section longer than 65535 bytes");
    b[at] = n & 255; b[at + 1] = n >>> 8;
    b.set(s, at + 2);
    at += 2 + n;
  }
  return at;
}
// Runs the module on input 0..end (8 spare zero bytes after it): {status, length of the answer}.
function run(end) {
  body.bytes.fill(0, end, end + 8);
  const r = body.runLength(end + 8);
  if (r.halt) { const e = new Error(`Mosaic module chads-wire halted ${r.halt}`); e.halt = r.halt; throw e; }
  return { status: body.bytes[body.outputBase], length: r.length - 8 };
}
function sectionsOut() {
  const b = body.bytes, out = [];
  let at = OUT;
  for (let index = 0; index < 9; ++index) {
    const n = b[at] | (b[at + 1] << 8);
    out.push(b.slice(at + 2, at + 2 + n));
    at += 2 + n;
  }
  return out;
}
const outside = () => new RangeError("Offset is outside the bounds of the DataView");

// wire::canonical(ArenaWireSnapshot) -> Uint8Array[9]
export function canonical(wire) {
  const w = new DataView(wire instanceof ArrayBuffer ? wire : wire.buffer, wire.byteOffset || 0, WIRE_BYTES);
  command(1, 0);
  body.bytes.set(new Uint8Array(w.buffer, w.byteOffset, WIRE_BYTES), 8);
  if (run(8 + WIRE_BYTES).status !== 1) throw outside();     // a count that runs past the snapshot
  return sectionsOut();
}
// wire::delta
export function delta(now, base) {
  command(2, base ? 1 : 0);
  let end = putSections(16, now);
  if (base) end = putSections(end, base);
  const r = run(end);
  return body.bytes.slice(OUT, OUT + r.length);
}
// wire::undelta: the sections, or null when the payload is refused.
export function undelta(payload, base) {
  const n = payload.length;
  // Each section costs the payload at most 3 bytes and two per byte of its (16-bit) length, so
  // a longer payload is refused whatever it holds; it is not shown to the module.
  if (n > PAYLOAD_MOST) return null;
  const keyed = !!base && n > 0 && payload[0] === 1;          // the base is only read for a delta frame
  command(3, keyed ? 1 : 0);
  body.data.setUint32(16, n, true); body.data.setUint32(20, 0, true);
  body.bytes.set(payload, 24);
  const end = keyed ? putSections(24 + n, base) : 24 + n;
  return run(end).status === 1 ? sectionsOut() : null;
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
    if (buffer[at] !== MARK || (kind !== FRAME_SNAPSHOT && kind !== FRAME_NOTICE && kind !== FRAME_REPLAY && kind !== FRAME_MAP && kind !== FRAME_TALK) || size >= MAX_MESSAGE) return null;
    if (buffer.length - at - 4 < size) break;
    found.push({ kind, payload: buffer.subarray(at + 4, at + 4 + size) });
    at += 4 + size;
  }
  return { found, rest: buffer.subarray(at) };
}
// wire::pack (the check's form: each section behind a 16-bit length)
export function pack(sections) {
  let size = 0;
  for (const s of sections) size += 2 + s.length;
  const out = new Uint8Array(size);
  let at = 0;
  for (const s of sections) { out[at] = s.length & 255; out[at + 1] = (s.length >>> 8) & 255; out.set(s, at + 2); at += 2 + s.length; }
  return out;
}

// wire::json then parse_snapshot, as one step: the ArenaWireSnapshot a native client holds after
// reading these sections. Returns null when wire::json or parse_snapshot would refuse (the client
// then drops the link); the checks are the ones that a host's own snapshot could fail.
export function snapshotOf(sections, out = new ArrayBuffer(WIRE_BYTES)) {
  const h = sections[0];
  // r232: 46 with match options; r234: 48 (the options in two bytes, a timed round's clock);
  // r235: 54 with Domination, 118 with the pickups, 124 with both; r246: and 8 more with a series
  if (sections.length !== 9 || ![32, 46, 48, 54, 56, 62, 118, 124, 126, 132].includes(h.length)) return null;
  // The largest section that passes is 255 rows; one too long to cross is refused like any other.
  for (let index = 1; index < 9; ++index) if (sections[index].length > SECTION_MOST) return null;
  command(4, 0);
  const r = run(putSections(8, sections));
  if (r.status === 0) return null;
  new DataView(out);                                           // an ArrayBuffer, as before
  const to = new Uint8Array(out);
  if (to.length < WIRE_BYTES) throw outside();
  to.set(body.bytes.subarray(OUT, OUT + WIRE_BYTES));
  if (to.length > WIRE_BYTES) to.fill(0, WIRE_BYTES);
  if (r.status === 3) throw outside();                         // a count that runs past the snapshot
  return r.status === 1 ? out : null;                          // 2: refused after the buffer was cleared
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
  // r228: whether the record may be sent is the Mosaic module chads-session (engine/session.js).
  if (!session.sendable(new Uint8Array(c.buffer, c.byteOffset, 64))) return null;
  const real = (x) => (Object.is(x, -0) ? "-0" : String(x));
  return `{"protocol":"${PROTOCOL}","input":[${ints[0]},${ints[1]},${real(yaw)},${real(pitch)},${fire & 1 ? "true" : "false"},${sprint ? "true" : "false"},${jump ? "true" : "false"},${steer},${weapon},${use},${reload},${press},${travelTo},${travelPress}${fire & 2 ? ",true" : ""}]}\n`;
  // r238: the 15th item, alt fire, goes only while it is held (an older host still reads the line)
}
// parse_input: a line (without its newline) -> ArenaMatchControls bytes (64), or null.
export function parseControls(line) {
  let body;
  try { body = JSON.parse(line); } catch { return null; }
  // r238: 14 items, or 15 with alt fire's (a boolean) last
  if (!body || body.protocol !== PROTOCOL || !Array.isArray(body.input) || (body.input.length !== 14 && body.input.length !== 15)) return null;
  const [f, r, yaw, pitch, fire, sprint, jump, steer, weapon, use, reload, press, travelTo, travelPress, alt = false] = body.input;
  if (typeof alt !== "boolean") return null;
  const int = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
  if (!int(f, -1, 1) || !int(r, -1, 1) || typeof yaw !== "number" || yaw < -PI || yaw > PI || typeof pitch !== "number"
      || pitch < -PITCH || pitch > PITCH || typeof fire !== "boolean" || typeof sprint !== "boolean" || typeof jump !== "boolean"
      || !int(steer, -1, 1) || !int(weapon, -1, 6) || !int(use, 0, 0x7fffffff) || !int(reload, 0, 0x7fffffff)
      || !int(press, 0, 0x7fffffff) || !int(travelTo, -1, 16 + PLAYERS - 1) || (travelTo > 3 && travelTo < 16)
      || !int(travelPress, 0, 0x7fffffff)) return null;
  const b = new Uint8Array(64), v = new DataView(b.buffer);
  v.setInt32(0, f, true); v.setInt32(4, r, true); v.setFloat64(8, yaw, true); v.setFloat64(16, pitch, true);
  v.setUint32(24, (fire ? 1 : 0) | (alt ? 2 : 0), true); v.setUint32(28, sprint ? 1 : 0, true); v.setUint32(32, jump ? 1 : 0, true);
  v.setInt32(36, steer, true); v.setInt32(40, weapon, true); v.setUint32(44, use, true); v.setUint32(48, reload, true);
  v.setUint32(52, press, true); v.setInt32(56, travelTo, true); v.setUint32(60, travelPress, true);
  return b;
}

export async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
