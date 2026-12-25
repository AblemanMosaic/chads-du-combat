// r219: the match's words. Seat names, the kill cam's banner, highlight labels, the banner over a
// replay or a watched bot and the stats panel's cells are written by the Mosaic PLATFORM module
// chads-match-text (platform/chads-match-text.hlir; Mosaic compiler r004: constant text as data,
// a declared platform binding). It hands each line to this file's one platform function, say(slot,
// bytes), through its generated binding layer. This file packs the numbers in and collects the
// lines; it makes no words. The JavaScript it replaces is tools/reference/match_text_r218.js.
import { MosaicInstance } from "../engine/mosaic.js";
import { instantiate } from "../engine/chads-match-text.bindings.js";
import { shipped } from "./shipped.js";

const files = await shipped("chads-match-text");
const fromUtf8 = new TextDecoder(), utf8 = new TextEncoder(), line = new Uint8Array(512);
let said = [];
const platform = instantiate(files.module, {
  say: (slot, bytes, cells) => {                       // cells: tx_buf, one byte in each 8-byte record
    for (let k = 0; k < bytes; ++k) line[k] = cells[8 * k];
    said.push([slot, fromUtf8.decode(line.subarray(0, bytes))]);
  },
}, { reads: "view" });
const body = new MosaicInstance(files.module, files.meta, platform.exports);
export const wordStats = { runs: 0, refused: 0 };

// values: after the operation word, each a Number (written as f64) or a BigInt (written as a word).
function run(op, values, extra = null, extraAt = 0) {
  const d = body.data;
  d.setBigUint64(0, BigInt(op), true);
  let at = 8;
  for (const v of values) { if (typeof v === "bigint") d.setBigUint64(at, BigInt.asUintN(64, v), true); else d.setFloat64(at, v, true); at += 8; }
  if (extra) { body.bytes.fill(0, at, extraAt); body.bytes.set(extra, extraAt); at = extraAt + extra.length; }
  said = [];
  const r = body.runLength(at);
  ++wordStats.runs;
  if (r.halt) { ++wordStats.refused; said = []; }
  return said;
}
const one = (lines) => (lines.length ? lines[0][1] : "");
const mask = (bots) => BigInt(bots >>> 0);

// "red bot 3", "player 2", "the world".
export const seatName = (seat, mode, bots) => one(run(1, [seat, mode, mask(bots)]));
// The kill cam's banner; weapon below 0: none named.
export const killBanner = (final, mode, bots, winner, killer, weapon, distance) =>
  one(run(2, [final ? 1n : 0n, mode, mask(bots), winner, killer, weapon, distance]));
// A highlight's label, from the rule chads-stats chose for it.
export const highlightLabel = (rule, count, metres, suffix, seat, mode, bots) =>
  one(run(3, [BigInt(rule), count, metres, suffix ? 1n : 0n, seat, mode, mask(bots)]));
function banner(kind, a, b, seconds, total, seat, mode, bots, label = "") {
  let text = utf8.encode(label);
  if (text.length > 256) { let end = 256; while (end > 0 && (text[end] & 0xC0) === 0x80) --end; text = text.subarray(0, end); }
  return one(run(4, [BigInt(kind), a, b, seconds, total, seat, mode, mask(bots), BigInt(text.length)], text, 128));
}
export const highlightBanner = (number, count, label, seconds, total) => banner(1, number, count, seconds, total, 0, 0, 0, label);
// state: 0 end, 1 paused, 2..5 the speeds from half to four times.
export const replayBanner = (seconds, total, state, seat, mode, bots) => banner(2, state, 0, seconds, total, seat, mode, bots);
export const watchingBanner = (seat, mode, taking) => banner(3, taking ? 1 : 0, 0, 0, 0, seat, mode, 0);
export const noHighlights = () => banner(4, 0, 0, 0, 0, 0, 0, 0);
// The stats panel: rows of [seat, kills, deaths, best streak, longest kill, dealt, accuracy,
// favourite]. Returns { title, heads[6], rows[][8], close }.
export function panelWords(titleWins, mode, winner, bots, rows) {
  const values = [titleWins ? 1n : 0n, mode, winner, mask(bots), BigInt(rows.length)];
  for (const row of rows) values.push(...row);
  const out = { title: "", heads: [], rows: rows.map(() => []), close: "" };
  for (const [slot, text] of run(5, values)) {
    if (slot === 0) out.title = text; else if (slot === 8) out.close = text;
    else if (slot < 8) out.heads[slot - 1] = text; else out.rows[(slot - 16) >> 3][(slot - 16) & 7] = text;
  }
  return out;
}
