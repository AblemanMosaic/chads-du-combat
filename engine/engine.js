// The live engine: the match, its bots and their sight tiles, all Mosaic on WebAssembly
// (world-match-web.wasm, world-match-tiles.wasm). The host logic around them is the native host's
// (arena-net-native.cpp arena_host_tick / battle_step, arena-native-smoke.cpp's Bot Battle set-up),
// in JS: which seat the player owns, handing a dead player's seat to a bot, taking a bot over.
//
// Every run's input bytes go through `stream` (FNV-1a 64 over run lengths and 8-byte words), so a
// native run of the same commands can be shown to be the same commands (proof/native_proof.py).
// Works in a Web Worker and in Node.

import { MosaicInstance, Words } from "./mosaic.js";
import { AMMO_BYTES, FRAME_BYTES, PLAYERS } from "./world.js";
import * as seats from "./seats.js";
import { Range, TARGETS, TARGET_SEATS } from "./range.js";      // r247

const P = 0x100000001b3n, M = (1n << 64n) - 1n;
export const FNV0 = 0xcbf29ce484222325n;

export class Stream {
  constructor() { this.h = FNV0; this.runs = 0; this.bytes = 0; }
  add(bytes) {
    let h = ((this.h ^ BigInt(bytes.length)) * P) & M;
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    for (let at = 0; at + 8 <= bytes.length; at += 8) h = ((h ^ v.getBigUint64(at, true)) * P) & M;
    this.h = h; this.runs += 1; this.bytes += bytes.length;
  }
  hex() { return this.h.toString(16).padStart(16, "0"); }
}

// The Bot Battle settings of arena-native-smoke.cpp (return fire, hunt snipers, aim tracking,
// rusher tactics on; aim error 1.0; no jet budget), seed and skill as chosen.
export function botsOpenWords(seed, skill) {
  return [71n, BigInt(seed >>> 0), BigInt(skill), 0x3FF0000000000000n, 1n, 1n, 1n, 1n, 0n, 0xBFF0000000000000n];
}

export function tileGroups(head) {
  // head: command 90's answer (6 + n words). Groups of tiles of at most 120,000 bytes (the order
  // check_world_match_bots.py uses), so the native run makes the same 91 commands.
  const v = new DataView(head.buffer, head.byteOffset, head.length);
  const per = Number(v.getBigUint64(8, true));
  const sizes = [];
  for (let k = 0; k < per * per; ++k) {
    const w = v.getBigUint64(48 + 8 * k, true);
    sizes.push((w & 0x80000000n) ? 512 + 16 * Number(w >> 32n) : 256);
  }
  const groups = [];
  let cur = [], size = 0;
  sizes.forEach((s, k) => {
    if (cur.length && size + s > 120000) { groups.push(cur); cur = []; size = 0; }
    cur.push(k); size += s;
  });
  if (cur.length) groups.push(cur);
  return { per, groups, total: sizes.reduce((a, b) => a + b, 0) };
}

function loadRun(record) {
  const w = new Words(16 + record.length + 8);
  w.w(1).w(record.length).bytes(record);
  return w.view8().slice();
}
const one = (...words) => { const w = new Words(8 * words.length); for (const x of words) w.w(x); return w.view8().slice(); };

// Builds a map's sight tiles on the tiles module, stepped: a generator yielding progress (0..1).
export function* buildTiles(tiles, record, stream = null) {
  const run = (bytes) => { if (stream) stream.add(bytes); return tiles.run(bytes); };
  run(loadRun(record));
  const begun = run(one(40)).output;          // u8 status (1 begun), i32 side, f64 cell, u64 cells
  if (begun[0] !== 1) throw new Error("sight grid refused (" + begun[0] + ")");
  const side = new DataView(begun.buffer, begun.byteOffset, begun.length).getInt32(1, true);
  const total = side * side, chunk = 4096;
  for (let at = 0; at < total; at += chunk) {
    run(one(41, chunk));
    yield 0.9 * Math.min(1, (at + chunk) / total);
  }
  const head = run(one(90)).output;
  const { groups, total: bytes } = tileGroups(head);
  const cells = new Uint8Array(bytes);
  let at = 0;
  for (const g of groups) {
    const out = run(one(91, g[0], g.length)).output;
    cells.set(out, at);
    at += out.length;
    yield 0.9 + 0.1 * at / bytes;
  }
  if (at !== bytes) throw new Error("tile bytes");
  return { head, cells };
}

export function tileRuns(head, cells) {
  const runs = [];
  const w = new Words(8 + head.length);
  w.w(72).bytes(head);
  runs.push(w.view8().slice());
  const n = cells.length / 8;
  for (let at = 0; at < n; at += 24000) {
    const k = Math.min(24000, n - at);
    const r = new Words(24 + 8 * k);
    r.w(73).w(at).w(k).bytes(cells.subarray(at * 8, (at + k) * 8));
    runs.push(r.view8().slice());
  }
  return runs;
}

// ArenaMatchControls (64 bytes) from a plain object.
export function controlBytes(c) {
  const b = new ArrayBuffer(64), v = new DataView(b);
  v.setInt32(0, c.forward | 0, true); v.setInt32(4, c.right | 0, true);
  v.setFloat64(8, c.yaw, true); v.setFloat64(16, c.pitch, true);
  v.setUint32(24, (c.fire ? 1 : 0) | (c.alt ? 2 : 0), true); v.setUint32(28, c.sprint ? 1 : 0, true); v.setUint32(32, c.jump ? 1 : 0, true);
  v.setInt32(36, c.steer | 0, true); v.setInt32(40, c.weapon, true);
  v.setUint32(44, c.use >>> 0, true); v.setUint32(48, c.reload >>> 0, true); v.setUint32(52, c.jump_press >>> 0, true);
  v.setInt32(56, c.travel_to ?? -1, true); v.setUint32(60, c.travel_press >>> 0, true);
  return new Uint8Array(b);
}

export class MatchEngine {
  constructor(matchModule, matchMeta) {
    this.match = new MosaicInstance(matchModule, matchMeta);
    this.stream = new Stream();
    this.words = new Words(4096);
  }
  run(bytes) { this.stream.add(bytes); return this.match.runLength(this._put(bytes)); }
  _put(bytes) { this.match.bytes.set(bytes, 0); return bytes.length; }
  must(bytes) {
    const r = this.run(bytes);
    if (r.halt) { const e = new Error(`match module halted ${r.halt}`); e.halt = r.halt; throw e; }
    return this.match.outputView(r.length);
  }

  // The Bot Battle as arena-native-smoke.cpp opens it: the match (seat 0 the player's), the server
  // bots in seats 1..bots, and with `watch` the player's own seat played by a bot too.
  setup(cfg, record, tiles) {
    this.cfg = { ...cfg };
    const status = (out, label) => { const s = new DataView(out.buffer, out.byteOffset, out.length).getBigUint64(0, true); if (s) throw new Error(`${label} refused (${s})`); };
    const load = this.must(loadRun(record));
    if (load[0] !== 1) throw new Error("world record refused");
    status(this.must(one(60, cfg.map, cfg.enemies, cfg.mode)), "open");
    if (cfg.round > 1) status(this.must(one(86, cfg.round)), "round");      // r243: a voted map goes on from the last one's rounds
    if (cfg.series) status(this.must(one(87, BigInt(cfg.series))), "series");         // r246: and with its series' tally (a decimal text)
    const w = this.words.reset();
    for (const x of botsOpenWords(cfg.seed, cfg.skill)) w.w(x);
    status(this.must(w.view8().slice()), "bots_open");
    for (const r of tileRuns(tiles.head, tiles.cells)) {
      const out = this.must(r);
      if (r[0] === 72) status(out, "tiles");
    }
    status(this.must(one(61, 0)), "enter 0");
    for (let seat = 1; seat <= cfg.bots; ++seat) status(this.must(one(74, seat)), `bot ${seat}`);
    // The seats the server bots play (ServerBots::bots, arena_bots_is_bot): kept by the host.
    this.bots = 0;
    for (let seat = 1; seat <= cfg.bots; ++seat) this.bots |= 1 << seat;
    this.local = 0;
    this.botMask = 0; this.alive = 0;
    if (cfg.watch) { status(this.must(one(82, 0)), "drive 0"); this.bots |= 1; }
    this.range = null;                       // r247: the practice range: its targets sit in seats 1 to 6
    if (cfg.range) { for (let seat = 1; seat <= TARGETS; ++seat) status(this.must(one(61, seat)), `target ${seat}`); this.range = new Range(); }
    this.request = -1;
    this.tick = 0;
    this.frame = new Uint8Array(FRAME_BYTES + AMMO_BYTES);   // r239: and the ammo words (_ammo)
    this.smoke = new Uint8Array(4000);
    this.smokeCount = 0;
    this.hash = 0n; this.botsHash = 0n;
    this.read();
  }
  read() {
    const w = this.words.reset();
    w.w(66).w(67).w(200).w(70);
    const out = this.must(w.view8().slice());
    this._reads(out, 0);
    this._rules();
    this._ammo();
  }
  // r232: a match with options (cfg.mode above its low byte: 256 low gravity, 512 capture the
  // flag, 1024 bot personalities) also reads them and its two flags (command 84) after every
  // read: [options, then per flag its state, carrier, x, y, z]. A match without has null, and
  // runs exactly the commands it always ran. Not part of the command stream.
  _rules() {
    if (!this.cfg || !(this.cfg.mode >>> 8)) { this.rules = null; return; }
    const r = this.match.runLength(this._put(one(84)));
    // r235: 61 words: then Domination's point C and the five pickups (5 words each, as a flag's)
    // and the twenty seats' power words
    // r246: and the match series' tally, 62 words
    if (r.halt || r.length !== 496) throw new Error("match options not read");
    const out = this.match.outputView(r.length), v = new DataView(out.buffer, out.byteOffset, out.length);
    const rules = [Number(v.getBigUint64(0, true))];
    for (let flag = 0; flag < 8; ++flag) {
      const at = 8 + 40 * flag;
      rules.push(Number(v.getBigUint64(at, true)), Number(v.getBigUint64(at + 8, true)),
                 v.getFloat64(at + 16, true), v.getFloat64(at + 24, true), v.getFloat64(at + 32, true));
    }
    for (let seat = 0; seat < 20; ++seat) rules.push(Number(v.getBigUint64(328 + 8 * seat, true)));
    rules.push(v.getUint32(488, true), v.getUint32(492, true));
    this.rules = rules;
  }
  // r239: a seat holding the Shard Cannon or the Gel Launcher (weapon 5 or 6 in the frame's gun
  // record): every seat's magazine of the weapon it holds (command 85) after the frame, where
  // wireSnapshot reads them.  Not part of the command stream; zeros when no seat holds one.
  _ammo() {
    const f = new DataView(this.frame.buffer, this.frame.byteOffset, this.frame.length);
    let wanted = false;
    for (let i = 0; i < PLAYERS && !wanted; ++i) wanted = f.getUint32(64 + 104 * i, true) !== 0 && f.getInt32(6128 + 64 * i, true) > 4;
    if (!wanted) { this.frame.fill(0, FRAME_BYTES); return; }
    const r = this.match.runLength(this._put(one(85)));
    if (r.halt || r.length !== 160) throw new Error("ammo not read");
    const out = this.match.outputView(r.length), v = new DataView(out.buffer, out.byteOffset, out.length);
    for (let i = 0; i < PLAYERS; ++i) f.setInt32(FRAME_BYTES + 4 * i, Number(v.getBigUint64(8 * i, true)), true);
  }
  _reads(out, at) {
    this.frame.set(out.subarray(at, at + FRAME_BYTES)); at += FRAME_BYTES;
    const v = new DataView(out.buffer, out.byteOffset, out.length);
    const s = Number(v.getBigUint64(at, true)), n = Number(v.getBigUint64(at + 8, true)); at += 16;
    if (s) throw new Error("read_smoke refused");
    this.smokeCount = n;
    this.smoke.set(out.subarray(at, at + 20 * n)); at += 20 * n;
    this.botMask = Number(v.getBigUint64(at, true)); this.alive = Number(v.getBigUint64(at + 8, true)); at += 16;
    if (this.range) this.botMask |= TARGET_SEATS;      // r247: shown as bots; no bot plays them
    return at;
  }
  isBot(slot) { return ((this.bots >>> slot) & 1) === 1; }
  isAlive(slot) { return ((this.alive >>> slot) & 1) === 1; }
  watching() { return this.isBot(this.local); }

  // One host tick: the player's controls (when their seat is not a bot's), battle_step, then
  // think, tick and the reads. controls: 64 bytes or null; request: a seat to take over, or -1.
  // Returns the commands it ran (for replays they are re-made from the same inputs).
  step(controls, request = -1) {
    if (this.range) {                        // r247: the targets, before anything else
      const r = this.range.before(this.frame), out = this.must(r.bytes), v = new DataView(out.buffer, out.byteOffset, out.length);
      r.plan.forEach((op, i) => { const s = v.getBigUint64(8 * i, true); if (s) throw new Error(`range command ${op} refused (${s})`); });
    }
    const w = this.words.reset();
    let k = 0;
    const plan = [];
    if (controls && !this.isBot(this.local)) { w.w(63).w(this.local).bytes(controls); plan.push(63); }
    if (request >= 0) this.request = request;
    // battle_step (arena-net-native.cpp): settle the player's seat. r227: the rule is the Mosaic
    // module chads-seats (engine/seats.js), the one the Windows host runs.
    // Local practice (cfg.practice) is not a Bot Battle: the player respawns, no bot drives.
    if (this.cfg.practice && !this.isBot(this.local)) this.request = -1;
    else {
      const from = this.local, wanted = this.request;
      const r = seats.settle((1 << from) >>> 0, this.bots, this.alive, from, wanted >= 0 && wanted < PLAYERS ? wanted : PLAYERS);
      if (r.act === 1) { w.w(82).w(from); plan.push(82); this.bots |= 1 << from; }
      if (r.act === 2) { w.w(80).w(r.seat); plan.push(80); this.bots &= ~(1 << r.seat); }
      this.local = r.seat; this.request = r.keep < PLAYERS ? r.keep : -1;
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
    at += 32;
    this._reads(out, at);
    this._rules();
    this._ammo();
    this.tick += 1;
    void k;
    return plan;
  }
  // r248: what a team message asks of the sender's bots: {seats that take it up, the nearest (99 none)}
  order(seat, word, place) {
    const b = new Uint8Array(40), v = new DataView(b.buffer);
    [91, seat, word].forEach((x, i) => v.setBigUint64(8 * i, BigInt(x), true));
    v.setFloat64(24, place ? place[0] / 100 : 0, true); v.setFloat64(32, place ? place[2] / 100 : 0, true);
    const o = this.must(b), w = new DataView(o.buffer, o.byteOffset, o.length);
    return { seats: Number(w.getBigUint64(0, true)), nearest: Number(w.getBigUint64(8, true)) };
  }
  // r255: what the bot in a seat knows (world-match command 92): n, its plan, n marks
  mind(seat) {
    const b = new Uint8Array(16), v = new DataView(b.buffer);
    v.setBigUint64(0, 92n, true); v.setBigUint64(8, BigInt(seat), true);
    return new BigUint64Array(this.must(b).slice().buffer);
  }
  // State for replay checkpoints: the module's memory and the host's own fields.
  checkpoint() {
    return { range: this.range && this.range.checkpoint(), memory: this.match.memoryCopy(), bots: this.bots, local: this.local, request: this.request, tick: this.tick,
             botMask: this.botMask, alive: this.alive, frame: this.frame.slice(), smoke: this.smoke.slice(),
             smokeCount: this.smokeCount, hash: this.hash, botsHash: this.botsHash, stream: [this.stream.h, this.stream.runs, this.stream.bytes] };
  }
  restore(c) {
    this.match.memoryRestore(c.memory);
    if (this.range) this.range.restore(c.range);      // r247
    Object.assign(this, { bots: c.bots, local: c.local, request: c.request, tick: c.tick, botMask: c.botMask, alive: c.alive,
                          hash: c.hash, botsHash: c.botsHash, smokeCount: c.smokeCount });
    this.frame.set(c.frame); this.smoke.set(c.smoke);
    [this.stream.h, this.stream.runs, this.stream.bytes] = c.stream;
    this._rules();
    this._ammo();
  }
}

export { one, loadRun };
