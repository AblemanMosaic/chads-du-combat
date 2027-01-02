// The engine thread: the Mosaic match (world-match-web.wasm) ticking at 30 Hz, its bots and their
// sight tiles, the native host's seat rules (engine.js). Every tick it posts the match frame, the
// jetpack smoke and the bots/alive masks; the page draws and hears them.
//
// Live: the player's latest controls are applied at each tick and recorded (tick, controls bytes
// when they change, seat requests), with the seed and settings: a replay re-runs the same
// commands and gets the same match. Replay: the recorded inputs are played back; seeking restores
// the nearest checkpoint (the module's memory) and runs forward.
//
// LAN host (cfg.lan): the match is a LanHostEngine (engine/lan-host.js): joining players' seats,
// controls and seat requests arrive from the page (which holds their WebRTC links) and are applied
// at the next tick, recorded with the tick like the host's own inputs, so the host's replay re-runs
// them. Each snapshot message carries the peers' seats; the page codes each peer's snapshot.
// A joined player's replay (cfg.joined) is the frames they received (native: the client records
// the frames as they arrive): played back by their times, decoded as the client decoded them.
import { MatchEngine, buildTiles } from "../engine/engine.js";
import { LanHostEngine } from "../engine/lan-host.js";
import { MosaicInstance } from "../engine/mosaic.js";
import { worldRecords, wireSnapshot } from "../engine/world.js";
import { undelta, snapshotOf, parseControls } from "../engine/wire.js";
import * as session from "../engine/session.js";
import { admit, STEP } from "../engine/admit.js";      // r245
import { voteOf } from "../engine/vote.js";      // r243
import { ReplayScan, snapOf } from "./stats.js";

let modules = null, records = null;
let tilesFor = new Map();                 // map -> {head, cells}
let engine = null, cfg = null, mode = "idle";
let latest = null, request = -1;          // live inputs
let lastRecorded = null;                  // the last controls bytes written to the log
let events = [], sentEvents = 0;          // recording: {t, c: Uint8Array} | {t, r: seat}
let replay = null;                        // {events, ticks, index, held, checkpoints, speed, paused, target}
let clock = 0, last = 0, timer = 0, paused = false;
const TICK = 1 / 30;

let mindSeat = -1;                        // r255: the watched bot whose knowledge the page shows
const post = (m, t) => postMessage(m, t || []);

function sameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; ++i) if (a[i] !== b[i]) return false;
  return true;
}

function snapshotMessage(extra = {}) {
  const frame = engine.frame.slice().buffer, smoke = engine.smoke.slice(0, 20 * engine.smokeCount).buffer;
  const mind = mindSeat >= 0 && mode === "live" ? engine.mind(mindSeat) : null;      // r255
  const peers = engine.peers ? [...engine.peers].map(([id, p]) => [id, p.seat]) : null;
  return [{ type: "snapshot", tick: engine.tick, frame, smoke, smokeCount: engine.smokeCount, bots: engine.botMask,
            seats: engine.bots, alive: engine.alive, local: engine.local, watching: engine.watching(), peers, mind, mindSeat, range: engine.range ? engine.range.now : null, rules: engine.rules,
            hash: engine.hash.toString(16).padStart(16, "0"), stream: engine.stream.hex(),
            replayChecked: replay ? replay.checked : 0, replayDiverged: replay ? replay.diverged : 0, ...extra }, [frame, smoke]];
}

// --- LAN host: the joining players (arena_host_tick's accept, read and deadline rules) ---------
// r228: what a line's seat request does, when a silent player is held still or dropped and the
// still controls are the Mosaic module chads-session (engine/session.js), the one the Windows
// host runs; this file carries its answers out.
let signedOnly = false;                   // r245: this match takes signed players only
let peerQueue = [];                       // {join | drop | line, id} in arrival order
const roundWon = () => new DataView(engine.frame.buffer, engine.frame.byteOffset).getInt32(44, true) >= 0;      // r243
const peerLinks = new Map();              // id -> {deadline, last (64 bytes), lastRecorded, seatPress, travelPress}
function peerControls(id, bytes, tick) {
  const link = peerLinks.get(id);
  if (!sameBytes(bytes, link.lastRecorded)) { events.push({ t: tick, p: id, c: bytes.slice() }); link.lastRecorded = bytes.slice(); }
  engine.setControls(id, bytes);
}
function hostPeers(now) {
  const tick = engine.tick;
  const queue = peerQueue; peerQueue = [];
  for (const m of queue) {
    if (m.join) {
      const o = {};
      // r245: the last word before a seat: the module, on what the page found out about this person;
      // the players of a match that moves to another map (kept) have been let in already
      const why = m.kept ? 0 : admit(STEP.seat, { ...m.facts, signedOnly });
      if (why) { post({ type: "peer-refused", id: m.id, why }); continue; }
      events.push({ t: tick, j: m.id, ...(m.from >= 0 ? { f: m.from } : {}), ...(m.keep ? { k: m.keep } : {}) });      // r246: f, the seat they had; r247: k, the seats kept
      const seat = engine.join(m.id, o, m.from, m.keep);
      if (seat < 0) { post({ type: "peer-full", id: m.id }); continue; }
      const last = new Uint8Array(64), v = new DataView(last.buffer);
      v.setFloat64(8, o.yaw, true); v.setInt32(40, -1, true); v.setInt32(56, -1, true);
      peerLinks.set(m.id, { deadline: now, last, lastRecorded: null, seatPress: m.press || 0, travelPress: 0 });
      post({ type: "peer-seat", id: m.id, seat });
    } else if (m.back) {                     // r247: a player who dropped is here again
      if (!peerLinks.has(m.id)) continue;
      events.push({ t: tick, b: m.id, o: m.back });
      const act = engine.back(m.id, m.back);
      post({ type: "peer-back", id: m.id, act, seat: engine.seatOf(m.id) });
    } else if (m.drop) {
      if (!peerLinks.has(m.id)) continue;
      peerLinks.delete(m.id);
      events.push({ t: tick, d: m.id });
      engine.drop(m.id);
    } else if (m.line !== undefined) {
      const link = peerLinks.get(m.id);
      if (!link) continue;
      const sent = parseControls(m.line);
      if (!sent) { peerQueue.push({ drop: true, id: m.id }); post({ type: "peer-bad", id: m.id }); continue; }
      // take_seat_request: 16 + a seat asks for that bot's seat; the match sees the press it saw.
      const r = session.line(link.seatPress, link.travelPress, sent);
      link.seatPress = r.seatPress; link.travelPress = r.travelPress;
      // r243: between rounds the first four seat requests are votes for the next map
      const vote = r.asked ? voteOf(roundWon(), r.seat) : -1;
      if (vote >= 0) post({ type: "vote", id: m.id, choice: vote });
      else if (r.asked) { events.push({ t: tick, p: m.id, r: r.seat }); engine.requestSeat(m.id, r.seat); }
      const bytes = r.controls;
      link.last = bytes; link.deadline = now;
      peerControls(m.id, bytes, tick);
    }
  }
  for (const [id, link] of peerLinks) {
    const quiet = session.quiet(now - link.deadline, link.last);
    if (quiet.act === 2) {                            // 8 s without a word: dropped
      peerLinks.delete(id); events.push({ t: tick, d: id }); engine.drop(id); post({ type: "peer-timeout", id });
    } else if (quiet.act === 1) peerControls(id, quiet.still, tick);   // 0.35 s: held still, facing as they last did
  }
}

// r248: team messages that ask something of the sender's bots, taken before the next tick
let orderQueue = [];
function takeOrders() {
  const queue = orderQueue; orderQueue = [];
  for (const q of queue) {
    events.push({ t: engine.tick, q });
    post({ type: "order", nearest: engine.order(...q).nearest });
  }
}
let applied = 0;                          // the jump press of the controls the last tick applied
function liveTick() {
  if (engine.peers) hostPeers(performance.now());
  if (orderQueue.length) takeOrders();
  const r = request; request = -1;
  const controls = latest;
  applied = controls && !engine.isBot(engine.local) ? new DataView(controls.buffer, controls.byteOffset).getUint32(52, true) : 0;
  if (controls && !engine.isBot(engine.local) && !sameBytes(controls, lastRecorded)) {
    events.push({ t: engine.tick, c: controls.slice() });
    lastRecorded = controls.slice();
  }
  if (r >= 0) events.push({ t: engine.tick, r });
  const t0 = performance.now();
  if (engine.peers) engine.stepHost(controls && !engine.isBot(engine.local) ? controls : null, r);
  else engine.step(controls && !engine.isBot(engine.local) ? controls : null, r);
  return performance.now() - t0;
}

// One recorded tick's inputs onto an engine (a replay, a scan): the host's own controls and
// request, and on a LAN host the players' joins, drops, controls and requests, in recorded order.
function applyRecorded(e, ev, state) {
  let r = -1;
  while (state.index < ev.length && ev[state.index].t === e.tick) {
    const x = ev[state.index++];
    if (x.j !== undefined) e.join(x.j, null, x.f, x.k);
    else if (x.b !== undefined) e.back(x.b, x.o);      // r247
    else if (x.q) e.order(...x.q);           // r248
    else if (x.d !== undefined) e.drop(x.d);
    else if (x.p !== undefined) { if (x.c) e.setControls(x.p, x.c); else e.requestSeat(x.p, x.r); }
    else if (x.c) state.held = x.c; else r = x.r;
  }
  if (state.index < ev.length && ev[state.index].t < e.tick) throw new Error("replay events out of order");
  const held = state.held && !e.isBot(e.local) ? state.held : null;
  if (e.peers) e.stepHost(held, r); else e.step(held, r);
}
const newEngine = (c) => (c.lan ? new LanHostEngine(modules.match.module, modules.match.meta) : new MatchEngine(modules.match.module, modules.match.meta));

function replayTick() {
  applyRecorded(engine, replay.events, replay);
  // The recorded match's state hashes (every 300 ticks and the last): the replay must meet each.
  const want = replay.hashes.get(engine.tick);
  if (want !== undefined && !replay.seen.has(engine.tick)) {
    replay.seen.add(engine.tick);
    if (want === engine.hash.toString(16).padStart(16, "0")) ++replay.checked; else ++replay.diverged;
  }
  if (engine.tick % replay.every === 0 && !replay.checkpoints.has(engine.tick)) {
    replay.checkpoints.set(engine.tick, { engine: engine.checkpoint(), index: replay.index, held: replay.held });
    if (replay.checkpoints.size > 14) {          // keep memory bounded: every other one goes
      const keys = [...replay.checkpoints.keys()].sort((a, b) => a - b);
      keys.forEach((k, i) => { if (k && i % 2) replay.checkpoints.delete(k); });
      replay.every *= 2;
    }
  }
}

function seek(target) {
  target = Math.max(0, Math.min(replay.ticks, Math.round(target)));
  replay.paused = !!replay.userPaused;   // the end of the replay paused it; a seek plays on
  let best = 0;
  for (const k of replay.checkpoints.keys()) if (k <= target && k > best) best = k;
  if (target < engine.tick || best > engine.tick) {
    const c = replay.checkpoints.get(best);
    engine.restore(c.engine); replay.index = c.index; replay.held = c.held;
  }
  const t0 = performance.now();
  let n = 0;
  while (engine.tick < target) {
    replayTick();
    if (++n % 300 === 0) post({ type: "progress", stage: "seek", fraction: (engine.tick - best) / Math.max(1, target - best) });
  }
  const [m, t] = snapshotMessage({ seeked: true, seekMs: performance.now() - t0 });
  post(m, t);
}

function loop() {
  const now = performance.now();
  const speed = replay ? replay.speed : 1;
  if (!paused && !(replay && replay.paused)) clock += Math.min(0.12, (now - last) / 1000) * speed;
  last = now;
  let ticks = 0;
  // Every tick's snapshot goes to the page (as the native host's stream does): the match tracker,
  // the kill cam's last seconds and the sounds see each one.
  while (clock >= TICK && ticks < 8) {
    clock -= TICK;
    let ms;
    if (mode === "live") ms = liveTick();
    else if (mode === "replay") {
      if (engine.tick >= replay.ticks) { replay.paused = true; clock = 0; post({ type: "replay-end" }); break; }
      replayTick();
    }
    ++ticks;
    const [m, t] = snapshotMessage({ ticks: 1, tickMs: ms, jumpPress: applied });
    post(m, t);
  }
  if (ticks) {
    if (mode === "live" && events.length > sentEvents) {
      post({ type: "events", events: events.slice(sentEvents), tick: engine.tick });
      sentEvents = events.length;
    }
  }
  if (mode === "live" && !ticks) post({ type: "idle-tick", tick: engine.tick });
}

// A replay without the live match's numbers (recorded before they were kept): played through once
// on a fresh engine and read through the match tracker, as scan_replay reads a native recording.
function scanReplay(cfg, recorded, ticks) {
  const e = newEngine(cfg);
  e.setup(cfg, records[cfg.map], tilesFor.get(cfg.map));
  const scan = new ReplayScan();
  const state = { index: 0, held: null };
  let lastPost = performance.now();
  const add = () => {
    const wire = wireSnapshot(e.frame, e.smoke, e.smokeCount, e.botMask, e.local, undefined, e.rules);
    if (wire) scan.add(e.tick / 30, snapOf(wire));
  };
  add();
  while (e.tick < ticks) {
    applyRecorded(e, recorded, state);
    add();
    if (performance.now() - lastPost > 100) { post({ type: "progress", stage: "scan", fraction: e.tick / ticks }); lastPost = performance.now(); }
  }
  return scan.end().summary();
}

// --- a joined player's replay: the received frames (CGRPLAY1, as the native client records) ----
export function parseRecording(bytes) {
  const b = new Uint8Array(bytes);
  if (String.fromCharCode(...b.subarray(0, 8)) !== "CGRPLAY1") throw new Error("not a recording");
  const head = b[8] | (b[9] << 8);
  const header = JSON.parse(new TextDecoder().decode(b.subarray(10, 10 + head)));
  if (header.protocol !== "cgpn-ffa-13") throw new Error("protocol");
  const list = [];
  let at = 10 + head;
  while (at + 8 <= b.length && b[at] === 0xC7 && b[at + 1] === 4) at += 4 + (b[at + 2] | (b[at + 3] << 8));      // r244: the host's map
  while (at + 8 <= b.length && b[at] === 0xC7 && b[at + 1] === 3) {
    const size = b[at + 2] | (b[at + 3] << 8);
    if (size < 5 || at + 4 + size > b.length) break;
    const ms = (b[at + 4] | (b[at + 5] << 8) | (b[at + 6] << 16) | (b[at + 7] << 24)) >>> 0;
    list.push({ ms, payload: b.subarray(at + 8, at + 4 + size) });
    at += 4 + size;
  }
  return { header, list };
}
let fr = null;                            // the frames replay
function frDecode(index, base) {
  const sections = undelta(fr.list[index].payload, base);
  if (!sections) throw new Error(`recorded frame ${index} does not decode`);
  return sections;
}
function frSnapshot(extra = {}) {
  const wire = snapshotOf(fr.sections);
  if (!wire) throw new Error(`recorded frame ${fr.index} is not a valid snapshot`);
  const ms = fr.list[fr.index].ms;
  return [{ type: "snapshot", tick: Math.round(ms * 30 / 1000), wire, bots: new DataView(wire).getUint32(10224, true),
            local: new DataView(wire).getUint32(4, true), hash: "", stream: "", replayChecked: 0, replayDiverged: 0, ...extra }, [wire]];
}
function frStep() {
  fr.sections = frDecode(fr.index + 1, fr.index >= 0 ? fr.sections : null);
  ++fr.index;
  if (fr.index % 300 === 0 && !fr.checkpoints.has(fr.index)) fr.checkpoints.set(fr.index, fr.sections);
}
function startFramesReplay(m) {
  clearInterval(timer);
  const parsed = parseRecording(m.bytes);
  fr = { list: parsed.list, header: parsed.header, index: -1, sections: null, checkpoints: new Map(), clock: 0, speed: 1, paused: false, userPaused: false, ended: false };
  if (!fr.list.length) throw new Error("the recording has no frames");
  if (m.scan) {
    const scan = new ReplayScan();
    let base = null;
    fr.list.forEach((f, i) => {
      base = frDecode(i, base);
      const wire = snapshotOf(base);
      if (wire) scan.add(f.ms / 1000, snapOf(wire));
    });
    post({ type: "scan", scan: scan.end().summary() });
  }
  mode = "frames"; replay = null; engine = null;
  frStep();
  fr.clock = fr.list[0].ms;
  const [s, t] = frSnapshot({ started: true, setupMs: 0 });
  post(s, t);
  last = performance.now();
  timer = setInterval(framesLoop, 4);
}
function framesLoop() {
  const now = performance.now();
  if (!fr.paused) fr.clock += Math.min(120, now - last) * fr.speed;
  last = now;
  let n = 0;
  while (fr.index + 1 < fr.list.length && fr.list[fr.index + 1].ms <= fr.clock && n < 8) {
    frStep(); ++n;
    const [s, t] = frSnapshot({ ticks: 1 });
    post(s, t);
  }
  if (fr.index + 1 >= fr.list.length && !fr.ended) { fr.ended = true; fr.paused = true; post({ type: "replay-end" }); }
}
function framesControl(m) {
  if (!fr) return;
  if (m.speed) fr.speed = m.speed;
  if (m.paused !== undefined) fr.paused = fr.userPaused = m.paused;
  if (m.seek !== undefined) {
    const t0 = performance.now();
    const target = Math.max(0, m.seek) * 1000 / 30;
    let want = 0;
    while (want + 1 < fr.list.length && fr.list[want + 1].ms <= target) ++want;
    let best = 0;
    for (const k of fr.checkpoints.keys()) if (k <= want && k > best) best = k;
    if (want < fr.index || best > fr.index) {
      if (best === 0) { fr.index = -1; fr.sections = null; frStep(); }
      else { fr.index = best; fr.sections = fr.checkpoints.get(best); }
    }
    while (fr.index < want) frStep();
    fr.clock = Math.max(fr.list[fr.index].ms, target);
    fr.ended = false; fr.paused = !!fr.userPaused;
    const [s, t] = frSnapshot({ seeked: true, seekMs: performance.now() - t0 });
    post(s, t);
  }
}

async function loadTiles(map, how, file) {
  if (tilesFor.has(map)) return { source: "memory", ms: 0 };
  const t0 = performance.now();
  if (how === "prebuilt") {
    const v = new DataView(file);
    const h = v.getUint32(0, true), c = v.getUint32(4, true);
    tilesFor.set(map, { head: new Uint8Array(file, 8, h).slice(), cells: new Uint8Array(file, 8 + h, c).slice() });
    return { source: "prebuilt", ms: performance.now() - t0 };
  }
  const tiles = new MosaicInstance(modules.tiles.module, modules.tiles.meta);
  const gen = buildTiles(tiles, records[map]);
  let r, lastPost = 0;
  while (!(r = gen.next()).done) {
    if (performance.now() - lastPost > 50) { post({ type: "progress", stage: "tiles", fraction: r.value }); lastPost = performance.now(); }
  }
  tilesFor.set(map, r.value);
  return { source: "built", ms: performance.now() - t0 };
}

onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === "init") {
      modules = {
        match: { module: await WebAssembly.compile(m.match), meta: m.matchMeta },
        tiles: { module: await WebAssembly.compile(m.tiles), meta: m.tilesMeta },
      };
      records = worldRecords(m.worlds);
      post({ type: "ready" });
    } else if (m.type === "map") {           // r244: a map from a file in place of a shipped one, or that one back
      records[m.map] = new Uint8Array(m.record); tilesFor.delete(m.map);
    } else if (m.type === "mind") mindSeat = m.seat;      // r255
    else if (m.type === "tiles") {
      const r = await loadTiles(m.map, m.how, m.file);
      post({ type: "tiles-ready", map: m.map, ...r, bytes: tilesFor.get(m.map).cells.length });
      if (r.source === "built") {
        const t = tilesFor.get(m.map);
        const file = new Uint8Array(8 + t.head.length + t.cells.length);
        const v = new DataView(file.buffer);
        v.setUint32(0, t.head.length, true); v.setUint32(4, t.cells.length, true);
        file.set(t.head, 8); file.set(t.cells, 8 + t.head.length);
        const digest = await crypto.subtle.digest("SHA-256", file);
        post({ type: "tiles-digest", map: m.map, sha256: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("") });
      }
    } else if (m.type === "start" || m.type === "replay") {
      clearInterval(timer);
      cfg = m.cfg;
      if (m.type === "replay" && m.scan) post({ type: "scan", scan: scanReplay(cfg, m.events, m.ticks) });
      const t0 = performance.now();
      engine = newEngine(cfg);
      engine.setup(cfg, records[cfg.map], tilesFor.get(cfg.map));
      events = []; sentEvents = 0; lastRecorded = null; latest = null; request = -1; paused = false;
      // r243: a match moving to a voted map (carry) keeps its players: each joins the new match
      // first thing, by the seats they had, with the last request press seen from them
      const stay = m.carry ? m.carry.filter((id) => peerLinks.has(id)).map((id) => ({ join: true, kept: true, id, press: peerLinks.get(id).seatPress, from: m.seats ? m.seats[id] : -1 })) : [];
      peerQueue = stay; peerLinks.clear(); orderQueue = [];
      if (!m.carry) signedOnly = false;      // r245
      if (m.type === "replay") {
        mode = "replay";
        replay = { hashes: new Map(m.hashes || []), seen: new Set(), checked: 0, diverged: 0, events: m.events, ticks: m.ticks, index: 0, held: null, checkpoints: new Map(), every: 600, speed: 1, paused: false };
        replay.checkpoints.set(0, { engine: engine.checkpoint(), index: 0, held: null });
      } else { mode = "live"; replay = null; }
      const setupMs = performance.now() - t0;
      clock = 0; last = performance.now();
      const [s, t] = snapshotMessage({ started: true, setupMs });
      post(s, t);
      timer = setInterval(loop, 4);
    } else if (m.type === "input") {
      if (m.controls) latest = new Uint8Array(m.controls);
      if (m.request >= 0) request = m.request;
    } else if (m.type === "peer-join") {
      if (mode === "live" && engine && engine.peers) peerQueue.push({ join: true, id: m.id, facts: m.facts, keep: m.keep, kept: m.known });
      else post({ type: "peer-full", id: m.id });
    } else if (m.type === "peer-back") {      // r247
      if (mode === "live" && engine && engine.peers) peerQueue.push({ back: m.old, id: m.id });
    } else if (m.type === "order") {          // r248
      if (mode === "live" && engine && orderQueue.length < 40) orderQueue.push([m.seat, m.word, m.place]);
    } else if (m.type === "admission") {
      signedOnly = !!m.signed;               // r245
    } else if (m.type === "peer-line") {
      if (mode === "live" && engine && engine.peers) peerQueue.push({ line: m.line, id: m.id });
    } else if (m.type === "peer-drop") {
      if (mode === "live" && engine && engine.peers) peerQueue.push({ drop: true, id: m.id });
    } else if (m.type === "frames-replay") {
      startFramesReplay(m);
    } else if (m.type === "frames-control") {
      framesControl(m);
    } else if (m.type === "debug") {
      post({ type: "debug", tick: engine && engine.tick, request: engine && engine.request, local: engine && engine.local,
             bots: engine && engine.bots, alive: engine && engine.alive, botMask: engine && engine.botMask, mode, paused });
    } else if (m.type === "pause") {
      paused = m.paused;
    } else if (m.type === "replay-control") {
      if (mode === "frames") return framesControl(m);
      if (!replay) return;
      if (m.speed) replay.speed = m.speed;
      if (m.paused !== undefined) replay.paused = replay.userPaused = m.paused;
      if (m.seek !== undefined) seek(m.seek);
    } else if (m.type === "stop") {
      clearInterval(timer);
      if (mode === "live" && engine) post({ type: "events", events: events.slice(sentEvents), tick: engine.tick, final: true });
      sentEvents = events.length;
      mode = "idle";
      post({ type: "stopped" });
    } else if (m.type === "proof") {
      // Determinism proof on this thread (the game's engine, as live).
      const { proveMap, parseTiles } = await import("../proof/proof-core.js");
      const tiles = parseTiles(m.file);
      const gen = proveMap(modules.match.module, modules.match.meta, records[m.ref.map], tiles, m.ref, m.cfg);
      let r;
      while (!(r = gen.next()).done) post({ type: "proof-progress", key: m.key, ...r.value });
      post({ type: "proof-result", key: m.key, result: r.value });
    }
  } catch (error) {
    post({ type: "error", message: String(error && error.stack || error) });
  }
};
