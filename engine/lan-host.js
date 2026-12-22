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
// Peers are named by an id (the order they joined); everything that changes the match is an input
// (a join, a drop, controls, a seat request) so the host's replay re-makes the same match.
import { MatchEngine } from "./engine.js";
import { PLAYERS } from "./world.js";

const one = (...words) => { const b = new Uint8Array(8 * words.length), v = new DataView(b.buffer); words.forEach((x, i) => v.setBigUint64(8 * i, BigInt(x), true)); return b; };

export class LanHostEngine extends MatchEngine {
  setup(cfg, record, tiles) {
    super.setup(cfg, record, tiles);
    this.battle = !cfg.practice;
    this.peers = new Map();          // id -> {seat, controls (64 bytes or null), request}
  }
  human(slot) {
    if (slot === this.local) return true;
    for (const p of this.peers.values()) if (p.seat === slot) return true;
    return false;
  }
  // takeover_seat: a bot's seat on the side with fewer people (then the lowest), or PLAYERS.
  takeoverSeat() {
    let best = PLAYERS, bestHumans = PLAYERS;
    for (let slot = 0; slot < PLAYERS; ++slot) {
      if (this.human(slot) || !this.isBot(slot)) continue;
      let humans = 0;
      for (let other = 0; other < PLAYERS; ++other) if (this.human(other) && (other % 4 < 2) === (slot % 4 < 2)) ++humans;
      if (humans < bestHumans) { best = slot; bestHumans = humans; }
    }
    return best;
  }
  status(out, label) {
    const s = new DataView(out.buffer, out.byteOffset, out.length).getBigUint64(0, true);
    if (s) throw new Error(`${label} refused (${s})`);
  }
  // The accept loop: the seat the peer got, or -1 when the match is full.
  join(id, yawOut) {
    let slot = PLAYERS;
    for (let candidate = 0; candidate < PLAYERS; ++candidate)
      if (!this.human(candidate) && !(this.battle && this.isBot(candidate))) { slot = candidate; break; }
    let takeover = false;
    if (slot === PLAYERS && this.battle) { slot = this.takeoverSeat(); takeover = slot < PLAYERS; }
    if (slot === PLAYERS) return -1;
    if (takeover) { this.status(this.must(one(80, slot)), `release ${slot}`); this.bots &= ~(1 << slot); }
    else this.status(this.must(one(61, slot)), `enter ${slot}`);
    this.peers.set(id, { seat: slot, controls: null, request: -1 });
    this.read();
    if (yawOut) yawOut.yaw = new DataView(this.frame.buffer).getFloat64(4688 + 72 * slot + 24, true);
    return slot;
  }
  drop(id) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    if (this.battle) {
      if (this.isBot(p.seat)) return;
      this.status(this.must(one(82, p.seat)), `drive ${p.seat}`); this.bots |= 1 << p.seat;
    } else this.status(this.must(one(62, p.seat)), `leave ${p.seat}`);
    this.read();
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
        if (!this.isBot(slot)) {
          if (!this.isAlive(slot)) { w.w(82).w(slot); plan.push(82); this.bots |= 1 << slot; }
          return [slot, -1];
        }
        if (wanted < 0 || wanted >= PLAYERS) return [slot, -1];
        if (wanted !== slot && (this.human(wanted) || !this.isBot(wanted))) return [slot, -1];
        if (!this.isAlive(wanted)) return [slot, wanted];
        w.w(80).w(wanted); plan.push(80); this.bots &= ~(1 << wanted);
        return [wanted, -1];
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
