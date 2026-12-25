// r227: who sits where in a hosted match. The rules are the sealed Mosaic module chads-seats
// (windows/arena-native/chads-seats.hlir), the one the Windows host runs; this file only hands it
// the numbers. humans, bots and alive are bit masks over the 20 seats; a seat of 20 means none.
// The engine worker imports this file, so the module is read through game/shipped.js (nothing
// that waits on the network may be awaited while a worker starts).
import { MosaicInstance } from "./mosaic.js";
import { shipped } from "../game/shipped.js";
const files = await shipped("chads-seats");
const rules = new MosaicInstance(files.module, files.meta);
export const seatStats = { runs: 0 };
function ask(command, battle, humans, bots, alive, seat, wanted) {
  const v = new DataView(rules.bytes.buffer);
  [command, battle ? 1 : 0, humans >>> 0, bots >>> 0, alive >>> 0, seat, wanted].forEach((x, i) => v.setBigUint64(8 * i, BigInt(x), true));
  const r = rules.runLength(56);
  ++seatStats.runs;
  if (r.halt) throw new Error(`seat rules refused (${r.halt})`);
  const o = new DataView(rules.bytes.buffer), at = rules.outputBase;
  return [Number(o.getBigUint64(at, true)), Number(o.getBigUint64(at + 8, true)), Number(o.getBigUint64(at + 16, true))];
}
// A player joins: {seat (20: full), takeover (a bot's seat: release the bot; else enter the seat)}.
// taken: the seats that are not free (a server bot plays them).
export function join(battle, humans, bots, taken) { const [seat, takeover] = ask(1, battle, humans, bots, taken, 0, 20); return { seat, takeover: takeover === 1 }; }
// Bot Battle, before the ticks: {seat owned after, keep (the request kept, 20: none), act (0 nothing, 1 a bot drives the old seat, 2 release the bot in seat)}.
export function settle(humans, bots, alive, seat, wanted) { const [after, keep, act] = ask(2, true, humans, bots, alive, seat, wanted); return { seat: after, keep, act }; }
// A player leaves: 0 nothing, 1 a bot drives the body on, 2 the seat leaves the match.
export function leave(battle, bots, seat) { return ask(3, battle, 0, bots, 0, seat, 20)[0]; }
