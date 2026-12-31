// The LAN host (arena-net-native.cpp, struct Host and arena_host_tick) around the Mosaic match:
// the host's own player plus joining players ("peers"), each in a seat of the one authoritative
// match. The seat rules are native's:
//   * a joining player gets the lowest seat that no person holds and no server bot plays
//     (arena_match_enter); when every seat is a bot's in a Bot Battle, they take over a bot's seat
//     on the side with fewer people, the lowest such seat (takeover_seat, arena_bots_release);
//     else the match is full and they are refused ("The match is full.");
//   * a player who leaves: in a Bot Battle a bot plays their body on (arena_bots_drive), unless a
//     bot already does; otherwise the seat leaves the match (arena_match_leave);
//   * Bot Battle, before each tick (battle_step): the host's own player, then each peer by seat: a
//     dead player's seat goes to a bot and they watch; a watching player's request moves them into
//     the living bot body they asked for (kept while that body waits to respawn); the connection
//     moves with its player.
// r227: which seat and which command is the Mosaic module chads-seats (engine/seats.js), the one
// the Windows host runs; this file carries its answers out.
// Peers are named by an id (the order they joined); everything that changes the match is an input
// (a join, a drop, controls, a seat request) so the host's replay re-makes the same match.
import { MatchEngine } from "./engine.js";
import { PLAYERS } from "./world.js";
import * as seats from "./seats.js";
import { newcomer, returning } from "./talk.js";      // r247

const one = (...words) => { const b = new Uint8Array(8 * words.length), v = new DataView(b.buffer); words.forEach((x, i) => v.setBigUint64(8 * i, BigInt(x), true)); return b; };

export class LanHostEngine extends MatchEngine {
  setup(cfg, record, tiles) {
    super.setup(cfg, record, tiles);
    this.battle = !cfg.practice;
    this.peers = new Map();          // id -> {seat, controls (64 bytes or null), request}
    // r246: a series going on on a voted map: whose rounds each seat holds now (by the seat they
    // had before), so that each player finds their own where they sit down
    this.held = cfg.series && !(cfg.mode & 1) ? Array.from({ length: PLAYERS }, (_, i) => i) : null;
    if (cfg.from > 0 && this.held) { this.bring(cfg.from, this.local); this.read(); }
  }
  human(slot) {
    if (slot === this.local) return true;
    for (const p of this.peers.values()) if (p.seat === slot) return true;
    return false;
  }
  // The seats people hold, as a bit mask.
  humans() {
    let mask = 1 << this.local;
    for (const p of this.peers.values()) mask |= 1 << p.seat;
    return mask >>> 0;
  }
  status(out, label) {
    const s = new DataView(out.buffer, out.byteOffset, out.length).getBigUint64(0, true);
    if (s) throw new Error(`${label} refused (${s})`);
  }
  // r246: the rounds the player of the last map's seat `from` won come to seat `to`
  bring(from, to) {
    if (!this.held) return;
    const at = this.held.indexOf(from);
    if (at < 0 || at === to) return;
    this.status(this.must(one(88, at, to)), `rounds of ${from}`);
    [this.held[at], this.held[to]] = [this.held[to], this.held[at]];
  }
  // The accept loop: the seat the peer got, or -1 when the match is full.
  // from: the seat a player kept from the last map had there (r246); kept: the seats of players
  // who dropped and may come back (r247), which a newcomer gets last
  join(id, yawOut, from = -1, kept = 0) {
    const { seat: slot, takeover } = seats.join(this.battle, this.humans(), this.bots, this.battle ? this.bots : kept ? newcomer(this.humans(), kept) : 0);
    if (slot === PLAYERS) return -1;
    if (takeover) { this.status(this.must(one(80, slot)), `release ${slot}`); this.bots &= ~(1 << slot); }
    else this.status(this.must(one(61, slot)), `enter ${slot}`);
    this.peers.set(id, { seat: slot, controls: null, request: -1 });
    if (from >= 0) this.bring(from, slot);
    this.read();
    if (yawOut) yawOut.yaw = new DataView(this.frame.buffer).getFloat64(4688 + 72 * slot + 24, true);
    return slot;
  }
  drop(id) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    const act = seats.leave(this.battle, this.bots, p.seat);
    if (act === 0) return;
    if (act === 1) { this.status(this.must(one(82, p.seat)), `drive ${p.seat}`); this.bots |= 1 << p.seat; }
    else this.status(this.must(one(62, p.seat)), `leave ${p.seat}`);
    this.read();
  }
  // r247: a player who dropped is back (joined again, wherever there was room). old: {seat, round,
  // numbers [kills, deaths, shots, hits, damage], rounds (won in the series, 8 none), away (ms)}
  back(id, old) {
    const p = this.peers.get(id);
    if (!p) return 0;
    const f = new DataView(this.frame.buffer, this.frame.byteOffset);
    const r = returning(this.battle, this.humans(), this.bots, p.seat, old.seat, f.getUint32(4, true), old.round, old.away);
    if (r.act === 2) {
      this.status(this.must(one(62, p.seat)), `leave ${p.seat}`);
      this.status(this.must(one(61, old.seat)), `enter ${old.seat}`);
      p.seat = old.seat;
    } else if (r.act === 3) {      // a bot plays the seat they were given, and they take their old body
      if (!this.isBot(p.seat)) { this.status(this.must(one(82, p.seat)), `drive ${p.seat}`); this.bots |= 1 << p.seat; }
      p.request = old.seat;
    }
    if (r.act === 2) this.read();
    if (r.numbers || r.rounds) {
      const g = new DataView(this.frame.buffer, this.frame.byteOffset), s = p.seat;
      const now = [g.getInt32(64 + 104 * s + 24, true), g.getInt32(64 + 104 * s + 28, true), g.getUint32(4448 + 4 * s, true), g.getUint32(4528 + 4 * s, true), g.getUint32(4608 + 4 * s, true)];
      this.status(this.must(one(89, s, ...(r.numbers ? old.numbers : now), r.rounds ? old.rounds : 8)), `numbers of ${s}`);
    }
    this.read();
    return r.act;
  }
  setControls(id, controls) { const p = this.peers.get(id); if (p) p.controls = controls; }
  requestSeat(id, seat) { const p = this.peers.get(id); if (p) p.request = seat; }
  seatOf(id) { const p = this.peers.get(id); return p ? p.seat : -1; }

  // One host tick: the peers' controls (by seat), the host's own, battle_step, then the bots and
  // the match as MatchEngine.step does.
  stepHost(controls, request = -1) {
    const w = this.words.reset();
    const plan = [];
    const bySeat = [...this.peers.values()].sort((a, b) => a.seat - b.seat);
    for (const p of bySeat) if (p.controls && !this.isBot(p.seat)) { w.w(63).w(p.seat).bytes(p.controls); plan.push(63); }
    if (controls && !this.isBot(this.local)) { w.w(63).w(this.local).bytes(controls); plan.push(63); }
    if (request >= 0) this.request = request;
    if (this.battle) {
      const settle = (slot, wanted) => {        // -> [seat owned after, request kept]
        const r = seats.settle(this.humans(), this.bots, this.alive, slot, wanted >= 0 && wanted < PLAYERS ? wanted : PLAYERS);
        if (r.act === 1) { w.w(82).w(slot); plan.push(82); this.bots |= 1 << slot; }
        if (r.act === 2) { w.w(80).w(r.seat); plan.push(80); this.bots &= ~(1 << r.seat); }
        return [r.seat, r.keep < PLAYERS ? r.keep : -1];
      };
      [this.local, this.request] = settle(this.local, this.request);
      for (const p of bySeat) [p.seat, p.request] = settle(p.seat, p.request);
    } else {
      this.request = -1;
      for (const p of bySeat) p.request = -1;
    }
    w.w(76).w(65).w(78).w(81).w(66).w(67).w(200).w(70);
    const out = this.must(w.view8().slice());
    const v = new DataView(out.buffer, out.byteOffset, out.length);
    let at = 0;
    for (const op of plan) {
      const s = v.getBigUint64(at, true); at += 8;
      if (s) throw new Error(`command ${op} refused (${s})`);
    }
    const think = v.getBigUint64(at, true), tick = v.getBigUint64(at + 8, true);
    if (think) throw new Error(`think refused (${think})`);
    if (tick) throw new Error(`tick refused (${tick})`);
    this.hash = v.getBigUint64(at + 16, true);
    this.botsHash = v.getBigUint64(at + 24, true);
    this._reads(out, at + 32);
    this._rules();
    this._ammo();                      // r246: the Shard Cannon's and the Gel Launcher's rounds, as step() does
    this.tick += 1;
    return plan;
  }
  checkpoint() {
    const c = super.checkpoint();
    c.peers = [...this.peers.entries()].map(([id, p]) => [id, { ...p, controls: p.controls && p.controls.slice() }]);
    return c;
  }
  restore(c) {
    super.restore(c);
    this.peers = new Map((c.peers || []).map(([id, p]) => [id, { ...p, controls: p.controls && p.controls.slice() }]));
  }
}
