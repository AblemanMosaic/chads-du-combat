// r214: who killed whom, the match's numbers and its best moments, read from snapshots alone.
// The rules are the sealed Mosaic module chads-stats (windows/arena-native/chads-stats.hlir:
// chads-match-stats.h rule for rule; checked against the native tracker's own output on a native
// recording by tools/check_match_stats.js, and against the r213 JavaScript by
// tools/check_stats_module.mjs). This file only packs a tracker's numbers and two snapshots into
// the module's input, runs it and puts the answer back into plain objects; it also builds the
// highlight labels (r219: the words are the platform module chads-match-text's, game/words.js) and keeps a replay scan's rounds.
//
// The module keeps no state: a Tracker's numbers live here, in its own fields, and go in and out
// with every observe. So every Tracker (the live one, its copies, replay scans) shares the one
// module instance, and copy() is a copy of plain data.
import { PLAYERS, readPlayers, wireHeader } from "../engine/world.js";
import { MosaicInstance } from "../engine/mosaic.js";
import { shipped } from "./shipped.js";
import { seatName, highlightLabel } from "./words.js";
export { seatName };

export const MODE_TEAMS = 1;
// Weapon slots 0..4 as the HUD names them; 5 is a vehicle (run over or rammed). The page's own
// words come from chads-match-text now; these stay for the reference copies under tools/reference.
export const WEAPON_NAMES = ["AR-15", "Laser Rifle", "Mace Rocket Launcher", "Frag Grenade", "Sniper Rifle", "Vehicle", "Shard Cannon", "Gel Launcher", "Energy Katana"];
export const SHORT_WEAPONS = ["AR-15", "Laser", "Rocket", "Grenade", "Sniper", "Vehicle"];

// std::lround (half away from zero), for the page's own labels.
export const lround = (x) => (x < 0 ? -Math.round(-x) : Math.round(x));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// The module (game/shipped.js says how it is read on the page, in a worker and under Node).
const body = await (async () => { const files = await shipped("chads-stats"); return new MosaicInstance(files.module, files.meta); })();
// The module's layout (chads-stats.hlir's header).
// r250: nine weapon slots (0..4 the guns, 5 a vehicle, 6 the Shard Cannon, 7 the Gel Launcher, 8 the Energy Katana).
export const WEAPON_SLOTS = 9;
const ROW = 240, SNAP = 104, STATE_AT = 88, BEFORE_AT = 4888, NOW_AT = 6968, OBSERVE_BYTES = 9048;
const PLAYERS_OUT = 56, KILLS_OUT = 4856, KILL = 48, HIGHLIGHT = 80, MAX_KILLS = 2048;
const NUMBERS = ["kills", "deaths", "streak", "best_streak", "damage_taken", "firing_ticks", "jet_seconds", "longest_kill", "shots", "hits", "dealt"];
const SNAP_NUMBERS = [["x", 8], ["z", 16], ["health", 24], ["kills", 32], ["deaths", 40], ["fuel", 56], ["weapon", 64], ["vehicle", 72], ["shots", 80], ["hits", 88], ["dealt", 96]];
const word = (d, at, n) => { d.setUint32(at, n, true); d.setUint32(at + 4, 0, true); };
function run(op, length) {
  word(body.data, 0, op);
  const r = body.runLength(length);
  if (r.halt) { const e = new Error(`chads-stats halted ${r.halt}`); e.halt = r.halt; throw e; }
  return body.outputBase;
}
function putSnap(d, at, players) {
  for (let k = 0; k < PLAYERS; ++k, at += SNAP) {
    const p = players[k];
    if (!p.present) { body.bytes.fill(0, at, at + SNAP); continue; }
    word(d, at, 1); word(d, at + 48, p.shot ? 1 : 0);
    for (const [name, o] of SNAP_NUMBERS) d.setFloat64(at + o, p[name], true);
  }
}
function putWeapons(d, at, p) {
  for (let w = 0; w < WEAPON_SLOTS; ++w) { d.setFloat64(at + 8 * w, p.weapon_kills[w], true); d.setFloat64(at + 8 * WEAPON_SLOTS + 8 * w, p.weapon_ticks[w], true); }
}
function derived(p, which) {
  const d = body.data;
  d.setFloat64(8, p.shots, true); d.setFloat64(16, p.hits, true);
  putWeapons(d, 24, p);
  return body.data.getFloat64(run(3, 24 + 16 * WEAPON_SLOTS) + 8 * which, true);
}

// A wire snapshot (ArrayBuffer) as the plain numbers the tracker reads.
export function snapOf(wire) {
  const h = wireHeader(wire);
  return { round: h.round, mode: h.mode, bots: h.bots, winner: h.winner, slot: h.slot, players: readPlayers(wire) };
}

class Player {
  constructor() {
    this.seen = false;
    this.kills = 0; this.deaths = 0; this.streak = 0; this.best_streak = 0;
    this.damage_taken = 0; this.firing_ticks = 0; this.jet_seconds = 0; this.longest_kill = 0;
    this.weapon_kills = new Array(WEAPON_SLOTS).fill(0); this.weapon_ticks = new Array(WEAPON_SLOTS).fill(0);
    this.shots = 0; this.hits = 0; this.dealt = 0;
  }
  accuracy() { return derived(this, 0); }
  favourite() { return derived(this, 1); }            // most kills with; with none, most time firing
  copy() { const p = Object.assign(new Player(), this); p.weapon_kills = [...this.weapon_kills]; p.weapon_ticks = [...this.weapon_ticks]; return p; }
}

export class Tracker {
  constructor() {
    this.players = Array.from({ length: PLAYERS }, () => new Player());
    this.kills = []; this.round = 0; this.mode = 0; this.bots = 0;
    this.winner = -1; this.winner_at = -1; this.started = false;
  }
  copy() {
    const t = new Tracker();
    Object.assign(t, this);
    t.players = this.players.map((p) => p.copy());
    t.kills = this.kills.map((k) => ({ ...k }));
    return t;
  }
  takeCounters(k, p) {
    if (!p.present) return;
    const q = this.players[k];
    q.shots = p.shots; q.hits = p.hits; q.dealt = p.dealt;
  }
  reset(round) {
    this.players = Array.from({ length: PLAYERS }, () => new Player());
    this.kills = []; this.round = round; this.winner = -1; this.winner_at = -1;
  }
  // One snapshot after another (before = the last one seen). Returns how many kills were added to
  // the end of kills. A new round starts the numbers again.
  observe(before, now, t, dt) {
    let d = body.data;
    d.setFloat64(8, t, true); d.setFloat64(16, dt, true);
    word(d, 24, this.started ? 1 : 0);
    d.setFloat64(32, this.round, true); d.setFloat64(40, this.winner, true); d.setFloat64(48, this.winner_at, true);
    d.setFloat64(56, now.round, true); d.setFloat64(64, now.mode, true); d.setFloat64(72, now.bots, true); d.setFloat64(80, now.winner, true);
    for (let k = 0, at = STATE_AT; k < PLAYERS; ++k, at += ROW) {
      const p = this.players[k];
      word(d, at, p.seen ? 1 : 0);
      for (let n = 0; n < NUMBERS.length; ++n) d.setFloat64(at + 8 + 8 * n, p[NUMBERS[n]], true);
      putWeapons(d, at + 96, p);
    }
    putSnap(d, BEFORE_AT, before.players);
    putSnap(d, NOW_AT, now.players);
    const out = run(1, OBSERVE_BYTES);
    d = body.data;
    const added = d.getUint32(out, true);
    if (d.getUint32(out + 8, true)) { this.players = Array.from({ length: PLAYERS }, () => new Player()); this.kills = []; }
    this.started = true;
    this.round = d.getFloat64(out + 16, true); this.mode = d.getFloat64(out + 24, true); this.bots = d.getFloat64(out + 32, true);
    this.winner = d.getFloat64(out + 40, true); this.winner_at = d.getFloat64(out + 48, true);
    for (let k = 0, at = out + PLAYERS_OUT; k < PLAYERS; ++k, at += ROW) {
      const p = this.players[k];
      p.seen = d.getUint32(at, true) !== 0;
      for (let n = 0; n < NUMBERS.length; ++n) p[NUMBERS[n]] = d.getFloat64(at + 8 + 8 * n, true);
      for (let w = 0; w < WEAPON_SLOTS; ++w) { p.weapon_kills[w] = d.getFloat64(at + 96 + 8 * w, true); p.weapon_ticks[w] = d.getFloat64(at + 96 + 8 * WEAPON_SLOTS + 8 * w, true); }
    }
    for (let i = 0, at = out + KILLS_OUT; i < added; ++i, at += KILL)
      this.kills.push({ t: d.getFloat64(at, true), killer: d.getFloat64(at + 8, true), victim: d.getFloat64(at + 16, true),
                        weapon: d.getFloat64(at + 24, true), distance: d.getFloat64(at + 32, true), shared: d.getUint32(at + 40, true) !== 0 });
    return added;
  }
}

// The best moments of a round's kills: a run of kills by one player with under 4 s between them
// (two or more), a kill from 45 m or more, a fifth kill in a row, and the kill that won it. Each
// plays from 3 s before its first kill to 1 s after its last, from the killer's view. The module
// chooses, scores and orders them and says which label each gets; chads-match-text writes the words.
// More than 2,048 kills in one list (a round has about 70): the latest 2,048 are read.
export function highlights(kills, winner, mode, bots, limit = 5) {
  let d = body.data;
  const from = Math.max(0, kills.length - MAX_KILLS), n = kills.length - from;
  word(d, 8, n);
  d.setFloat64(16, winner, true); d.setFloat64(24, mode, true); d.setFloat64(32, limit, true);
  for (let i = 0, at = 40; i < n; ++i, at += 32) {
    const k = kills[from + i];
    d.setFloat64(at, k.t, true); d.setFloat64(at + 8, k.killer, true); d.setFloat64(at + 16, k.victim, true); d.setFloat64(at + 24, k.distance, true);
  }
  const out = run(2, 40 + 32 * n);
  d = body.data;
  const found = [];
  for (let i = 0, at = out + 8, count = d.getUint32(out, true); i < count; ++i, at += HIGHLIGHT) {
    const h = { start: d.getFloat64(at, true), end: d.getFloat64(at + 8, true), seat: d.getFloat64(at + 16, true), kind: d.getFloat64(at + 24, true),
                count: d.getFloat64(at + 32, true), distance: d.getFloat64(at + 40, true), score: d.getFloat64(at + 48, true), label: "" };
    found.push([h, d.getUint32(at + 56, true), d.getFloat64(at + 72, true), d.getUint32(at + 64, true)]);
  }
  // The labels after the list is read: each is a run of another module.
  return found.map(([h, rule, metres, suffix]) => { h.label = highlightLabel(rule, h.count, metres, suffix !== 0, h.seat, mode, bots); return h; });
}

// A whole replay through the tracker, round by round (scan_replay): each round's numbers at its
// end and the highlights. `frames` yields [seconds, snap] in order.
export class ReplayScan {
  constructor() { this.tracker = new Tracker(); this.rounds = []; this.highlights = []; this.before = null; this.last = 0; this.index = 0; }
  finish() {
    const tr = this.tracker;
    if (!tr.started) return;
    this.rounds.push(tr.copy());
    this.highlights.push(...highlights(tr.kills, tr.winner, tr.mode, tr.bots));
  }
  add(at, snap) {
    const tr = this.tracker;
    if (this.index && snap.round !== tr.round) this.finish();
    const added = tr.observe(this.index ? this.before : snap, snap, at, this.index ? clamp(at - this.last, 0, 0.2) : 0);
    this.before = snap; this.last = at; ++this.index;
    return added;
  }
  end() { this.finish(); return this; }
  // The scan so far as if it ended here (the live match's, for its saved replay), unchanged.
  closed() {
    const rounds = [...this.rounds], found = [...this.highlights], tr = this.tracker;
    if (tr.started) { rounds.push(tr.copy()); found.push(...highlights(tr.kills, tr.winner, tr.mode, tr.bots)); }
    return summaryOf(rounds, found);
  }
  // The scan as plain data (what a saved replay keeps), in the native --replay-stats shape.
  summary() { return summaryOf(this.rounds, this.highlights); }
}
function summaryOf(rounds, found) {
    return {
      rounds: rounds.map((r) => ({
        round: r.round, mode: r.mode, winner: r.winner, bots: r.bots,
        players: r.players.map((p, seat) => p.seen ? { seat, kills: p.kills, deaths: p.deaths, best_streak: p.best_streak,
          damage_taken: p.damage_taken, firing_ticks: p.firing_ticks, jet_seconds: p.jet_seconds, longest_kill: p.longest_kill,
          favourite: p.favourite(), shots: p.shots, hits: p.hits, dealt: p.dealt } : null).filter(Boolean),
        kills: r.kills.map((k) => ({ ...k })),
      })),
      highlights: found.map((h) => ({ ...h })),
    };
}
