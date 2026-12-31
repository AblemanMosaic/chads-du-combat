// r243: voting for the next map between rounds. The rules (which maps are offered, the count,
// which seat requests are votes) are the Mosaic module chads-vote (windows/arena-native/
// chads-vote.hlir), the one the Windows game runs; this file hands it the numbers.
import { MosaicInstance } from "./mosaic.js";
import { shipped } from "../game/shipped.js";
const files = await shipped("chads-vote");
const body = new MosaicInstance(files.module, files.meta);
export const NONE = 99;
function ask(words, answers) {
  const v = body.data;
  for (let i = 0; i < 21; ++i) v.setBigUint64(8 * i, BigInt(i < words.length ? words[i] : 0), true);
  const r = body.runLength(168);
  if (r.halt || r.length !== 8 * answers) throw new Error(`vote rules refused (${r.halt})`);
  const o = new DataView(body.bytes.buffer, body.outputBase);
  return Array.from({ length: answers }, (_, i) => Number(o.getBigUint64(8 * i, true)));
}
// The four choices' map records (99: none); the first is the map itself.
export const offer = (map, round, flags) => ask([1, map, round >>> 0, flags ? 1 : 0], 4);
// votes: choices 0..3, at most 20 -> {winner, counts}
export function tally(votes) {
  const [winner, ...counts] = ask([2, ...Array.from({ length: 20 }, (_, i) => votes[i] ?? NONE)], 5);
  return { winner, counts };
}
// A seat request that arrived: the choice it votes for, or -1 when it asks for a seat.
export const voteOf = (won, request) => ask([3, won ? 1 : 0, request], 1)[0] - 1;
