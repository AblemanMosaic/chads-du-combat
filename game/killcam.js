// r201: the kill cam and the match stats panel's own timing, as interactive_loop runs them: every
// live snapshot goes through the match tracker and into a ring of the last 5 s (150 snapshots).
// Killed by another player (your own seat, not a bot's), the last 2.4 s play again from the
// killer's seat through the watch camera; a match won within 1 s of its last kill plays that kill
// ("Final kill"), then the numbers; a win otherwise opens the numbers. The clip ends when it has
// played and 0.4 s more (1 s for a final kill) once you are up again (or 1.5 s after it played),
// at a new round, or on Space or a click. No DOM here: tools/check_killcam.js drives it in Node.
import { killBanner } from "./words.js";
import { MosaicInstance, loadModule } from "../engine/mosaic.js";

// r216: the clip's timing (when it is over, which snapshot to show) is the Mosaic module
// chads-killcam (windows/arena-native/chads-killcam.hlir), the one the Windows game runs.
const shipped = await loadModule("chads-killcam");
const timing = new MosaicInstance(shipped.module, shipped.meta);
export const killcamStats = { runs: 0, refused: 0 };

export const RING = 150, CLIP_SECONDS = 2.4;
// printf's %.0f (round half to even).

export class KillCam {
  constructor() {
    this.ring = [];
    this.active = false; this.final = false; this.skip = false;
    this.clip = []; this.clock = 0; this.index = -1; this.killer = -1; this.self = 0; this.round = 0; this.banner = "";
    this.wonSeen = false; this.finished = null; this.winUntil = -1;
    this.statsOpen = false; this.statsByWin = false;
    this.starts = 0; this.finals = 0; this.skips = 0; this.frames = 0;
  }
  // A live snapshot (wire: its bytes, kept; snap: snapOf(wire)) at t seconds, after the tracker
  // took it (added: the kills it added). Returns true when a clip starts.
  // r232: watcher: the page only watches (a watch link), so the snapshot's seat is not its own
  // and that seat's death starts no clip; a match's final kill still plays.
  observe(wire, snap, t, added, tracker, watcher = false) {
    this.ring.push({ wire, t });
    if (this.ring.length > RING) this.ring.shift();
    const self = snap.slot, selfBot = ((snap.bots >>> self) & 1) === 1;
    let shown = null, finalKill = false;
    for (let i = tracker.kills.length - added; i < tracker.kills.length; ++i) {
      const k = tracker.kills[i];
      if (k.killer >= 0 && k.victim === self && !selfBot && !watcher) shown = k;
    }
    if (tracker.winner >= 0 && !this.wonSeen) {
      this.wonSeen = true;
      this.finished = tracker.copy();
      this.winUntil = t + 10.0;          // the 6 s to the next round, and 4 s of it
      const last = tracker.kills[tracker.kills.length - 1];
      if (last && last.killer >= 0 && tracker.winner_at - last.t < 1.0) { shown = last; finalKill = true; }
      else if (!this.statsByWin && !this.statsOpen) this.statsOpen = this.statsByWin = true;
    }
    if (tracker.winner < 0) this.wonSeen = false;
    if (!shown || !this.ring.length || (this.active && !finalKill)) return false;
    this.clip = this.ring.filter((r) => r.t >= t - CLIP_SECONDS);
    this.killer = shown.killer; this.self = self; this.round = snap.round; this.final = finalKill;
    this.clock = 0; this.index = -1; this.active = true; this.skip = false;
    // r219: the banner's words are the platform module chads-match-text's (game/words.js).
    this.banner = killBanner(finalKill, snap.mode, snap.bots, tracker.winner, shown.killer, shown.weapon, shown.distance);
    if (finalKill) ++this.finals; else ++this.starts;
    return true;
  }
  // A frame: elapsed seconds (counted when not paused), the newest live snapshot's round and the
  // player's health in it. Returns {over} or {index, changed} (the clip frame to show).
  advance(elapsed, paused, liveRound, selfHealth) {
    if (!this.active) return { over: false, index: -1 };
    // The module reads at most 160 snapshots (a clip is 2.4 s: about 73).
    const d = timing.data, n = Math.min(this.clip.length, 160), from = this.clip.length - n;
    d.setBigUint64(0, 1n, true);
    d.setFloat64(8, this.clock, true); d.setFloat64(16, elapsed, true);
    d.setBigUint64(24, BigInt((paused ? 1 : 0) | (this.skip ? 2 : 0) | (this.final ? 4 : 0) | (liveRound !== this.round ? 8 : 0) | (selfHealth > 0 ? 16 : 0)), true);
    d.setBigUint64(32, BigInt(n), true);
    for (let i = 0; i < n; ++i) d.setFloat64(40 + 8 * i, this.clip[from + i].t, true);
    const r = timing.runLength(40 + 8 * n);
    ++killcamStats.runs;
    if (r.halt) { ++killcamStats.refused; this.active = this.skip = false; return { over: true, index: -1 }; }
    const o = timing.data, at = timing.outputBase;
    const over = o.getUint32(at, true) === 1;
    this.clock = o.getFloat64(at + 8, true);
    if (over) {
      if (this.skip) ++this.skips;
      this.active = this.skip = false;
      if (this.final && !this.statsOpen) this.statsOpen = this.statsByWin = true;
      return { over: true, index: -1 };
    }
    const index = from + o.getUint32(at + 16, true);
    const changed = index !== this.index;
    if (changed) { this.index = index; ++this.frames; }
    return { over: false, index, changed };
  }
  // The stats panel closes itself 10 s after a win it opened for.
  tick(t) { if (this.statsByWin && t > this.winUntil) this.statsOpen = this.statsByWin = false; }
  toggleStats() { this.statsOpen = !this.statsOpen; }
  // What the panel shows: the finished match's numbers for 10 s after a win, else this one's.
  numbers(tracker, t) {
    const last = !!this.finished && t <= this.winUntil;
    return { numbers: last ? this.finished : tracker, last };
  }
}

// The stats panel's rows (interactive_loop): seats seen, by kills (most first) then deaths
// (fewest first), stable; the top four and the player's own row below them.
export function statsRows(numbers, selfRow) {
  const seats = [];
  for (let k = 0; k < numbers.players.length; ++k) if (numbers.players[k].seen) seats.push(k);
  seats.sort((a, b) => {
    const p = numbers.players[a], q = numbers.players[b];
    return p.kills !== q.kills ? q.kills - p.kills : p.deaths - q.deaths;
  });
  if (seats.length > 4) {
    const listed = seats.slice(0, 4).includes(selfRow), present = seats.includes(selfRow);
    seats.length = 4;
    if (!listed && present) seats.push(selfRow);
  }
  return seats;
}
