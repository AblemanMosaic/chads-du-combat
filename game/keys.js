// r229: the match loop's key rules and match-flow decisions. The rules are the sealed Mosaic module
// chads-keys (windows/arena-native/chads-keys.hlir), the one the Windows game runs; this file only
// names the key, hands the module the numbers and reads its answer. Reading keys, the pointer
// lock, messages to the engine, sound and drawing stay with the page (game/main.js).
// The module is read through game/shipped.js (nothing here waits on the network in a worker).
import { MosaicInstance } from "../engine/mosaic.js";
import { shipped } from "./shipped.js";
const files = await shipped("chads-keys");
const rules = new MosaicInstance(files.module, files.meta);
export const keyStats = { runs: 0 };

// The module's names for the keys it has rules about (KeyboardEvent.code); any other key is 0.
export const KEY = { ArrowLeft: 1, ArrowRight: 2, KeyA: 3, KeyD: 4, Space: 5, ArrowUp: 6, ArrowDown: 7, KeyW: 8, KeyS: 9,
                     KeyR: 10, KeyH: 11, Comma: 12, Period: 13, PageUp: 14, PageDown: 15, Tab: 16, KeyE: 17, Backquote: 18, KeyM: 19,
                     KeyV: 20, KeyB: 21 };   // r234: V gives the watch camera back to the director (C is the page's camera distance)
// The module's flags.
export const MENU = 1, REPLAY = 2, KILLCAM = 4, WATCHING = 8, STATS = 16, PAUSED = 32, FIRST = 64, ENDED = 128, REQUESTED = 256, TAKE = 512;
// What a key does (answer.act) and what the left button does (press().what).
export const ACT = { none: 0, watch: 1, pause: 2, speed: 3, restart: 4, highlight: 5, jump: 6, skip: 7, stats: 8, take: 9, mouse: 10, talk: 11, director: 12, mind: 13 };
export const PRESS = { host: 0, nothing: 1, timeline: 2, skip: 3 };

// words: [index, value] with a number written as u64, {f: number} as f64.
function ask(command, words, length = 64) {
  const v = rules.data;
  for (let i = 0; i < 64; i += 8) v.setBigUint64(i, 0n, true);
  v.setBigUint64(0, BigInt(command), true);
  for (const [at, value] of words) {
    if (typeof value === "object") v.setFloat64(8 * at, value.f, true); else v.setBigUint64(8 * at, BigInt(value), true);
  }
  const r = rules.runLength(length);
  ++keyStats.runs;
  if (r.halt) throw new Error(`key rules refused (${r.halt})`);
  return new DataView(rules.bytes.buffer, rules.outputBase);
}
const n = (o, word) => Number(o.getBigUint64(8 * word, true));
const f = (o, word) => o.getFloat64(8 * word, true);

// A key went down. flags: MENU | REPLAY | KILLCAM | WATCHING | STATS | PAUSED | FIRST as they are;
// speedStep -1..2; talkNear, talkOpen: a contact or -1; mouseMode 0..2.
// Returns route (0 taken, 1 the menu's, 2 not a match key), act (ACT) and the numbers afterwards.
export function key(code, flags, speedStep, talkNear, talkOpen, mouseMode) {
  const o = ask(1, [[1, flags], [2, KEY[code] || 0], [3, speedStep + 1], [4, talkNear + 1], [5, talkOpen + 1], [6, mouseMode]]);
  return { route: n(o, 0), act: n(o, 1), paused: n(o, 2) === 1, speedStep: n(o, 3) - 1, speed: f(o, 4),
           watchStep: [0, -1, 1][n(o, 5)], seek: f(o, 6), statsOpen: n(o, 7) === 1, talkOpen: n(o, 8) - 1, mouseMode: n(o, 9) };
}
// The left button went down at canvas point (x, y); total: the replay's length (any unit).
// Returns what (PRESS), done (0..1 along the timeline) and time (done x total).
export function press(flags, x, y, total) {
  const o = ask(2, [[1, flags], [2, { f: x }], [3, { f: y }], [4, { f: total }]]);
  return { what: n(o, 0), done: f(o, 1), time: f(o, 2) };
}
// Where the replay goes: a point x on the timeline; a jump of `step` from `clock` (held to
// 0..total); a highlight starting at `start` (no later than total).
export function timelineTime(x, total) { return f(ask(3, [[1, 1], [2, { f: x }], [4, { f: total }]]), 1); }
export function jump(clock, step, total) { return f(ask(3, [[1, 2], [2, { f: clock }], [3, { f: step }], [4, { f: total }]]), 1); }
export function highlightStart(start, total) { return f(ask(3, [[1, 3], [2, { f: start }], [4, { f: total }]]), 1); }
// H: playing: the highlight playing or -1; starts: every highlight's start (seconds); clock:
// the replay's (seconds). Returns {which} to play, or {which: -1, notice} (none: the notice's seconds).
export function next(playing, starts, clock) {
  for (let from = 0; ;) {
    const count = starts.length, part = playing >= 0 ? 0 : Math.min(160, count - from);
    const words = [[1, playing + 1], [2, count], [3, { f: clock }], [4, from], [5, part]];
    for (let k = 0; k < part; ++k) words.push([6 + k, { f: starts[from + k] }]);
    const o = ask(4, words, 48 + 8 * part);
    const what = n(o, 0);
    if (what === 0) return { which: -1, notice: f(o, 2) };
    if (what === 1) return { which: n(o, 1) };
    from = n(o, 1);
  }
}
// A highlight is playing: flags MENU | PAUSED; clock and its end in seconds.
// Returns {act: 0 nothing, 1 play `which` next, 2 the reel is over}.
export function reel(flags, playing, count, clock, end) {
  const o = ask(5, [[1, flags], [2, playing + 1], [3, count], [4, { f: clock }], [5, { f: end }]]);
  return { act: n(o, 0), which: n(o, 1) };
}
// Which banner. flags: MENU | REPLAY | KILLCAM | WATCHING | PAUSED | ENDED | REQUESTED; now and
// until: the clock the "no highlights" notice is timed on. Returns kind (0 none, 1 a highlight's,
// 2 the replay's, 3 the watched bot's, 4 no highlights, 5 the kill cam's line) and a (2: the
// state 0 ended, 1 paused, 2..5 the speed; 3: 1 with a seat request outstanding).
export function banner(flags, speedStep, clock, total, now, until, playing) {
  const o = ask(6, [[1, flags], [2, speedStep + 1], [3, { f: clock }], [4, { f: total }], [5, { f: now }], [6, { f: until }], [7, playing + 1]]);
  return { kind: n(o, 0), a: n(o, 1) };
}
// Who is watched. flags: REPLAY | REQUESTED | TAKE; watchSeat -1 or a seat; step -1, 0, 1;
// present, bots: bit per seat. Returns seat, moved (the step changed it), take (ask for it).
export function watch(flags, watchSeat, step, own, present, bots) {
  const o = ask(7, [[1, flags], [2, watchSeat >= 0 ? watchSeat + 1 : 0], [3, step < 0 ? 1 : step > 0 ? 2 : 0], [4, own], [5, present >>> 0], [6, bots >>> 0]]);
  return { seat: n(o, 0), moved: n(o, 1) === 1, take: n(o, 2) === 1 };
}
