// r201: who killed whom, the match's numbers and its best moments, read from snapshots alone:
// chads-match-stats.h in JS, rule for rule (checked against the native tracker's own output on a
// native recording by tools/check_match_stats.js).
//
// A snapshot says who scored and who died, not who killed whom: with one scorer every death that
// tick is theirs; with several, each death goes to the nearest scorer with kills still to give,
// and the kill is marked shared. A death with no scorer is a suicide or a fall (killer -1).
// The same tracker runs on the live stream (the kill cam and the match stats panel) and over a
// replay (its highlights), so they always agree.
import { PLAYERS, readPlayers, wireHeader } from "../engine/world.js";

export const MODE_TEAMS = 1;
// Weapon slots 0..4 as the HUD names them; 5 is a vehicle (run over or rammed).
export const WEAPON_NAMES = ["AR-15", "Laser Rifle", "Mace Rocket Launcher", "Frag Grenade", "Sniper Rifle", "Vehicle"];
export const SHORT_WEAPONS = ["AR-15", "Laser", "Rocket", "Grenade", "Sniper", "Vehicle"];

// std::lround (half away from zero).
export const lround = (x) => (x < 0 ? -Math.round(-x) : Math.round(x));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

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
    this.weapon_kills = [0, 0, 0, 0, 0, 0]; this.weapon_ticks = [0, 0, 0, 0, 0, 0];
    this.shots = 0; this.hits = 0; this.dealt = 0;
  }
  accuracy() { return this.shots ? lround(100 * this.hits / this.shots) : -1; }
  favourite() {            // most kills with; with none, most time firing
    let best = -1, most = 0;
    for (let w = 0; w < 6; ++w) if (this.weapon_kills[w] > most) { most = this.weapon_kills[w]; best = w; }
    if (best >= 0) return best;
    for (let w = 0; w < 6; ++w) if (this.weapon_ticks[w] > most) { most = this.weapon_ticks[w]; best = w; }
    return best;
  }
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
    if (!this.started || now.round !== this.round) {
      this.reset(now.round);
      this.started = true;
      this.mode = now.mode; this.bots = now.bots;
      for (let k = 0; k < PLAYERS; ++k) { this.players[k].seen = !!now.players[k].present; this.takeCounters(k, now.players[k]); }
      return 0;
    }
    this.mode = now.mode; this.bots = now.bots;
    if (now.winner >= 0 && this.winner < 0) { this.winner = now.winner; this.winner_at = t; }
    const credit = new Array(PLAYERS).fill(0);
    let scorers = 0;
    for (let k = 0; k < PLAYERS; ++k) {
      const a = before.players[k], b = now.players[k], p = this.players[k];
      if (b.present) { p.seen = true; this.takeCounters(k, b); }
      if (!a.present || !b.present) continue;
      credit[k] = Math.max(0, b.kills - a.kills);
      scorers += credit[k] > 0 ? 1 : 0;
      if (b.deaths === a.deaths && b.health < a.health && a.health > 0) p.damage_taken += a.health - b.health;
      else if (b.deaths > a.deaths && a.health > 0) p.damage_taken += a.health;
      const held = b.vehicle >= 0 ? 5 : clamp(b.weapon, 0, 4);
      if (b.shot && b.health > 0) { ++p.firing_ticks; ++p.weapon_ticks[held]; }
      if (b.health > 0 && a.health > 0 && b.fuel < a.fuel - 1e-6) p.jet_seconds += dt;
    }
    const addedBefore = this.kills.length;
    for (let v = 0; v < PLAYERS; ++v) {
      const was = before.players[v], is = now.players[v];
      if (!was.present || !is.present || is.deaths <= was.deaths) continue;
      const victim = this.players[v];
      victim.deaths += is.deaths - was.deaths;
      victim.streak = 0;
      let killer = -1, best = 1e30;
      for (let k = 0; k < PLAYERS; ++k) {
        if (k === v || !credit[k]) continue;
        const q = before.players[k];
        const d = Math.hypot(q.x - was.x, q.z - was.z);
        if (d < best) { best = d; killer = k; }
      }
      const kill = { t, killer, victim: v, weapon: -1, distance: 0, shared: scorers > 1 };
      if (killer >= 0) {
        --credit[killer];
        const k = now.players[killer];
        kill.weapon = k.vehicle >= 0 ? 5 : clamp(k.weapon, 0, 4);
        kill.distance = Math.hypot(before.players[killer].x - was.x, before.players[killer].z - was.z);
        const p = this.players[killer];
        ++p.kills;
        p.best_streak = Math.max(p.best_streak, ++p.streak);
        p.longest_kill = Math.max(p.longest_kill, kill.distance);
        ++p.weapon_kills[kill.weapon];
      }
      this.kills.push(kill);
    }
    // Kills a scorer was given that no death this tick accounts for: counted, with no victim.
    for (let k = 0; k < PLAYERS; ++k)
      for (; credit[k] > 0; --credit[k]) {
        const p = this.players[k];
        ++p.kills;
        p.best_streak = Math.max(p.best_streak, ++p.streak);
      }
    return this.kills.length - addedBefore;
  }
}

// The seat's name as the HUD's banners give it: "red bot 3", "player 2".
export function seatName(seat, mode, bots) {
  if (seat < 0) return "the world";
  let name = mode === MODE_TEAMS ? (seat % 4 < 2 ? "red " : "blue ") : "";
  name += ((bots >>> seat) & 1) ? "bot " : "player ";
  return name + (seat + 1);
}

// The best moments of a round's kills: a run of kills by one player with under 4 s between them
// (two or more), a kill from 45 m or more, a fifth kill in a row, and the kill that won it. Each
// plays from 3 s before its first kill to 1 s after its last, from the killer's view.
export function highlights(kills, winner, mode, bots, limit = 5) {
  let found = [];
  const n = kills.length;
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; ++i) {
    if (kills[i].killer < 0 || used[i]) continue;
    let last = i, count = 1;
    for (let j = i + 1; j < n; ++j) {
      if (kills[j].killer !== kills[i].killer) continue;
      if (kills[j].t - kills[last].t >= 4.0) break;
      last = j; ++count;
    }
    if (count < 2) continue;
    for (let j = i; j <= last; ++j) if (kills[j].killer === kills[i].killer) used[j] = true;
    const names = ["", "", "Double kill", "Triple kill", "Quad kill"];
    found.push({ start: kills[i].t - 3.0, end: kills[last].t + 1.0, seat: kills[i].killer, kind: 1, count,
                 distance: 0, score: 40 * count, label: count <= 4 ? names[count] : `${count} kills` });
  }
  const streak = new Array(PLAYERS).fill(0);
  for (let i = 0; i < n; ++i) {
    const k = kills[i];
    if (k.victim >= 0) streak[k.victim] = 0;
    if (k.killer < 0) continue;
    const run = ++streak[k.killer];
    const won = winner >= 0 && i + 1 === n
      && (mode === MODE_TEAMS ? (k.killer % 4 < 2 ? 0 : 1) === winner : k.killer === winner);
    const longShot = k.distance >= 45.0;
    if (!won && (used[i] || (!longShot && run !== 5))) continue;
    const h = { start: k.t - 3.0, end: k.t + 1.0, seat: k.killer, kind: 0, count: 1, distance: k.distance, score: 0, label: "" };
    if (won) { h.kind = 4; h.score = 1000; h.label = "Winning kill"; }
    else if (longShot) { h.kind = 2; h.score = Math.trunc(k.distance); h.label = `Long shot  ${lround(k.distance)} m`; }
    else { h.kind = 3; h.score = 60; h.label = "Five in a row"; }
    if (won && used[i]) {
      for (const m of found)
        if (m.seat === k.killer && m.end >= k.t && m.start <= k.t) { m.kind = 4; m.score = 1000; m.label += "  \u00b7  winning kill"; }
      continue;
    }
    used[i] = true;
    found.push(h);
  }
  found = found.map((h, i) => [h, i]).sort((a, b) => (b[0].score - a[0].score) || (a[1] - b[1])).map((x) => x[0]);
  if (found.length > limit) found.length = limit;
  found.sort((a, b) => a.start - b.start);
  for (const h of found) {
    h.start = Math.max(0, h.start);
    h.label += "  \u00b7  " + seatName(h.seat, mode, bots);
  }
  return found;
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
