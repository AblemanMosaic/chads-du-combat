// r228: a hosted session's rules about a player's control lines. The rules are the sealed Mosaic
// module chads-session (windows/arena-native/chads-session.hlir), the one the Windows host and
// client run; this file only hands it the numbers. Controls are ArenaMatchControls bytes (64).
// The engine worker imports this file, so the module is read through game/shipped.js (nothing
// that waits on the network may be awaited while a worker starts).
import { MosaicInstance } from "./mosaic.js";
import { shipped } from "../game/shipped.js";
const files = await shipped("chads-session");
const rules = new MosaicInstance(files.module, files.meta);
export const sessionStats = { runs: 0 };
function ask(command, first, second, controls) {
  if (!controls || controls.length !== 64) throw new Error("session rules: controls are 64 bytes");
  const v = new DataView(rules.bytes.buffer);
  v.setBigUint64(0, BigInt(command), true); v.setBigUint64(8, first, true); v.setBigUint64(16, second, true);
  new Uint8Array(rules.bytes.buffer, 24, 64).set(controls);
  const r = rules.runLength(88);
  ++sessionStats.runs;
  if (r.halt) throw new Error(`session rules refused (${r.halt})`);
  return new DataView(rules.bytes.buffer, rules.outputBase);
}
const bits = new DataView(new ArrayBuffer(8));
// A control line arrived (take_seat_request). seatPress: the highest seat-request press seen from
// this player; travelPress: the travel press the match last saw from them. Returns both afterwards,
// asked (the line asked for a seat), seat (the seat asked for) and the controls the match is given.
export function line(seatPress, travelPress, controls) {
  const o = ask(1, BigInt(seatPress >>> 0), BigInt(travelPress >>> 0), controls);
  return { seatPress: Number(o.getBigUint64(0, true)), travelPress: Number(o.getBigUint64(8, true)),
           asked: o.getBigUint64(16, true) === 1n, seat: Number(o.getBigUint64(24, true)),
           controls: new Uint8Array(o.buffer.slice(o.byteOffset + 32, o.byteOffset + 96)) };
}
// A player's silence, in milliseconds since their last line: act 0 nothing, 1 held still (still:
// the controls that hold them, facing as last does), 2 dropped.
export function quiet(ms, last) {
  bits.setFloat64(0, ms, true);
  const o = ask(2, bits.getBigUint64(0, true), 1n, last);
  return { act: Number(o.getBigUint64(0, true)), still: new Uint8Array(o.buffer.slice(o.byteOffset + 8, o.byteOffset + 72)) };
}
// May this controls record be sent as a control line (control_packet's range check)?
export function sendable(controls) { return ask(3, 0n, 0n, controls).getBigUint64(0, true) === 1n; }
