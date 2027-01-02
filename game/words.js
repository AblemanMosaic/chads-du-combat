// r219: the match's words. Seat names, the kill cam's banner, highlight labels, the banner over a
// replay or a watched bot and the stats panel's cells are written by the Mosaic PLATFORM module
// chads-match-text (platform/chads-match-text.hlir; Mosaic compiler r004: constant text as data,
// a declared platform binding). It hands each line to this file's one platform function, say(slot,
// bytes), through its generated binding layer. This file packs the numbers in and collects the
// lines; it makes no words. The JavaScript it replaces is tools/reference/match_text_r218.js.
// r228: the module also places and draws the match loop's own HUD additions (the goal banner, the
// stats panel, the replay's timeline) through hud_fill, hud_text and hud_room; this file passes the
// numbers and carries the calls out on the HUD it was given. The JavaScript that drew them is
// tools/reference/overlay_r227.js.
import { MosaicInstance } from "../engine/mosaic.js";
import { instantiate } from "../engine/chads-match-text.bindings.js";
import { shipped } from "./shipped.js";
import { weaponAt } from "./profile.js";

const files = await shipped("chads-match-text");
const fromUtf8 = new TextDecoder(), utf8 = new TextEncoder(), line = new Uint8Array(512);
let said = [];
let canvas = null;                                     // the HUD a drawing run draws into
const platform = instantiate(files.module, {
  say: (slot, bytes, cells) => {                       // cells: tx_buf, one byte in each 8-byte record
    for (let k = 0; k < bytes; ++k) line[k] = cells[8 * k];
    said.push([slot, fromUtf8.decode(line.subarray(0, bytes))]);
  },
  // paint = colour + 16777216 * opacity
  hud_fill: (x, y, right, low, paint) => { if (canvas) canvas.fill(x, y, right, low, paint % 16777216, Math.floor(paint / 16777216)); },
  // look = colour + 33554432 * alignment + 4294967296 * the text's bytes
  hud_text: (x, y, right, low, look, cells) => {
    if (!canvas) return;
    const bytes = Math.floor(look / 4294967296), low32 = look % 4294967296;
    for (let k = 0; k < bytes; ++k) line[k] = cells[8 * k];
    canvas.text(fromUtf8.decode(line.subarray(0, bytes)), x, y, right, low, low32 % 16777216, Math.floor(low32 / 33554432) % 4, 0);
  },
  hud_room: () => 1,                                   // the page's HUD has no fixed room to run out of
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

// ---- r228: drawn by the module -------------------------------------------------------------
// One drawing run into `hud` (fill and text as game/hud.js has them); false when the body refused
// (then nothing was drawn: a refusal comes before the first call).
function draw(hud, op, values, extra = null, extraAt = 0) {
  canvas = hud;
  const before = wordStats.refused;
  try { run(op, values, extra, extraAt); } finally { canvas = null; }
  return wordStats.refused === before;
}
// The goal banner with words of the module's own: a highlight, the replay, a watched bot, or no
// highlights (the arguments of the four banner functions above).
function goal(hud, kind, a, b, seconds, total, seat, mode, bots, label = "") {
  let text = utf8.encode(label);
  if (text.length > 256) { let end = 256; while (end > 0 && (text[end] & 0xC0) === 0x80) --end; text = text.subarray(0, end); }
  return draw(hud, 6, [BigInt(kind), a, b, seconds, total, seat, mode, mask(bots), BigInt(text.length)], text, 128);
}
export const drawHighlightBanner = (hud, number, count, label, seconds, total) => goal(hud, 1, number, count, seconds, total, 0, 0, 0, label);
export const drawReplayBanner = (hud, seconds, total, state, seat, mode, bots) => goal(hud, 2, state, 0, seconds, total, seat, mode, bots);
// r234: auto 1 the director has the camera, 2 the watcher has (V gives it back), 0 neither said
export const drawWatchingBanner = (hud, seat, mode, taking, auto = 0) => goal(hud, 3, taking ? 1 : 0, auto, 0, 0, seat, mode, 0);
export const drawNoHighlights = (hud) => goal(hud, 4, 0, 0, 0, 0, 0, 0, 0);
// r233: a flag call of capture the flag: call 0 taken, 1 dropped, 2 returned, 3 captured; team 0 red, 1 blue.
export const drawFlagCall = (hud, call, team) => goal(hud, 5, call, team, 0, 0, 0, 0, 0);
// The goal banner with a line made elsewhere (the kill cam's, kept from when its kill was seen).
// No words: nothing drawn. The module's text room is 512 bytes: a longer line (the game makes
// none) is drawn here as it always was.
export function drawGoalText(hud, text) {
  if (!text) return true;
  const bytes = utf8.encode(text);
  if (bytes.length > 512) { hud.fill(330, 58, 870, 88, 0x0A1116, 220); hud.text(text, 338, 60, 862, 86, 0xFFD36B, 1, 0); return true; }
  return draw(hud, 6, [0n, 0, 0, 0, 0, 0, 0, 0n, BigInt(bytes.length)], bytes, 128);
}
// The stats panel: the arguments of panelWords and the player's own seat (its row is highlighted).
export function drawPanel(hud, titleWins, mode, winner, bots, self, rows) {
  const values = [titleWins ? 1n : 0n, mode, winner, mask(bots), BigInt(rows.length), self];
  for (const row of rows) values.push(...row);
  return draw(hud, 7, values);
}
// r235: the match-end screen under a panel of `rows` rows: the awards chads-director chose
// (its command 3: MVP seat, kills, deaths, damage seat, damage, accuracy seat, accuracy %, hold
// seat, hold seconds) and the seconds to the next match (0: none).
// r240: own, the player's own three most used weapons as [slot, accuracy %] (at most 3; none: no line)
export function drawEnd(hud, a, countdown, mode, bots, rows, own = null) {
  const w = (x) => BigInt(Math.max(0, Math.floor(x)));
  const values = [w(a[0]), w(a[1]), w(a[3]), w(a[4]), w(a[5]), w(a[6]), w(a[7]), w(a[8]), w(countdown), mode, mask(bots), w(rows)];
  if (own && own.length) for (let k = 0; k < 3; ++k) values.push(k < own.length ? w(own[k][0]) : 99n, k < own.length ? w(Math.min(100, own[k][1])) : 0n);
  return draw(hud, 9, values);
}
// r240: [slot, accuracy %] of the three slots with the most shots in a kills/shots/hits record of 24
export function ownAccuracy(r) {
  const shots = (k) => r[weaponAt(1, k)], hits = (k) => r[weaponAt(2, k)];
  return [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((k) => r && shots(k) > 0).sort((a, b) => shots(b) - shots(a) || a - b).slice(0, 3)
    .map((k) => [k, Math.floor(Math.min(hits(k), shots(k)) * 100 / shots(k))]);
}
// r240: the hit marker (age in ms, kind 0 a hit 1 a kill), the damage marks ([sector, age ms],
// at most 4) and the status feed ([kind, a, b, c, age ms], at most 5), drawn by the module's op 10.
// r241: sounds, the sound indicator's marks: [sector 0..15, kind (0 a shot, 1 a blast, 2 a jetpack or vehicle), age ms]
export function drawFeedback(hud, markerAge, markerKind, mode, bots, me, marks, lines, sounds = []) {
  const w = (x) => BigInt(Math.max(0, Math.min(4294967295, Math.floor(x))));
  const m = marks.slice(-4), n = lines.slice(-5);
  const values = [w(markerAge), w(markerKind), mode, mask(bots), w(me), w(m.length)];
  for (let k = 0; k < 4; ++k) values.push(k < m.length ? w(m[k][0]) : 0n, k < m.length ? w(m[k][1]) : 0n);
  values.push(w(n.length));
  for (const l of n) values.push(...l.map(w));
  if (sounds.length) {
    const q = sounds.slice(-8);
    values.push(w(q.length));
    for (const s of q) values.push(...s.map(w));
  }
  return draw(hud, 10, values);
}
// r243: the vote for the next map: own the player's choice (99 none), counts the votes or null
// (only the host's page knows them), choices the four map records (99 none), seconds left.
export function drawVote(hud, own, choices, counts, seconds) {
  return draw(hud, 11, [own, counts ? 1 : 0, ...choices, ...(counts || [0, 0, 0, 0]), Math.max(0, Math.min(999, Math.ceil(seconds)))].map(BigInt));
}
// r246: the match series: its tally (engine/world.js seriesOf), the player's own seat (99 none), the round is won
export function drawSeries(hud, tally, mode, bots, me, won) {
  return draw(hud, 12, [tally, mode === 1 ? 1n : 0n, mask(bots), BigInt(me), won ? 1n : 0n]);
}
// The replay's timeline: the bar at `played` of `total` seconds and a mark at each of `starts`
// (seconds). The module takes 171 marks a run: more go in further runs, in order.
export function drawTimeline(hud, played, total, starts) {
  let ok = true;
  for (let from = 0; from === 0 || from < starts.length; from += 160) {
    const part = starts.slice(from, from + 160);
    ok = draw(hud, 8, [from === 0 ? 1n : 0n, played, total, BigInt(part.length), ...part]) && ok;
  }
  return ok;
}
// r247: quick messages: the list's lit word (0 closed), what was said [seat, word, age ms] (at most
// 4) and the markers [x, y, word, metres, opacity] (at most 6), as chads-talk places them.
export const drawTalk = (hud, list, teams, bots, own, said, marks) =>
  draw(hud, 13, [list, teams ? 1 : 0, bots >>> 0, own, said.length, marks.length, 0, ...said.flat(), ...marks.flat()].map((x) => BigInt(x)));
// r248: everyone's connection: rows of {seat, delay (ms, -1 not known), late (%)}; line: only one's own, when it is bad
export const drawLinks = (hud, line, teams, bots, own, rows) =>
  draw(hud, 15, [line ? 1 : 0, teams ? 1 : 0, bots >>> 0, own, rows.length, 0, ...rows.flatMap((r) => [r.seat, r.delay < 0 ? 10000 : r.delay, r.late])].map((x) => BigInt(x)));
// r255: what the watched bot knows (engine.mind's words: n, plan, n marks) on the minimap; plan 98: only
// how to open it, 99: nothing to show here
export const drawMind = (hud, half, mind) =>
  draw(hud, 16, [new BigUint64Array(new Float64Array([half]).buffer)[0], mind[1], mind[0], 0n, 0n, 0n, ...mind.subarray(2, 2 + Number(mind[0]))]);
// r247: the practice range: {state, down, accuracy, left, bestDown, bestAccuracy, fresh}, the weapon held
export const drawRange = (hud, r, weapon) =>
  draw(hud, 14, [r.state, r.down, r.accuracy, r.left, r.bestDown, r.bestAccuracy, weapon, r.fresh ? 1 : 0].map((x) => BigInt(x)));
