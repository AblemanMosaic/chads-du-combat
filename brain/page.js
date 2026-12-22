// The Chads bot brain in a browser: Mosaic source compiled here to WebAssembly by the SH2 f64
// WASM target, then a recorded native Bot Battle replayed through it. Every step is checked
// against the native Windows build (result, fuel, output hash); each bot's state is carried from
// its own previous WASM step, so one wrong bit would show in every step after it.
"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const PLAYERS = 192, STATE = 2112, GRID = 16096, STATE_OUT = 128, STATE_BYTES = GRID - STATE;
  const TICK_MS = 1000 / 30;
  const view = {trails: new Map(), last: null};
  let replay = null, playing = true, speed = 1;

  function fnv(bytes) {
    let h = 1469598103934665603n;
    for (let i = 0; i < bytes.length; i++) { h ^= BigInt(bytes[i]); h = (h * 1099511628211n) & 0xffffffffffffffffn; }
    return h;
  }
  const hex = buffer => Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, "0")).join("");
  const set = (id, text, cls) => { const e = $(id); e.textContent = text; if (cls) e.className = cls; };

  async function gunzip(buffer) {
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function parse(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (String.fromCharCode(...bytes.subarray(0, 4)) !== "BBT1") throw new Error("not a page trace");
    const jsonLength = dv.getUint32(4, true);
    const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + jsonLength)));
    const events = [];
    let at = 8 + jsonLength;
    while (at < bytes.length) {
      const kind = bytes[at];
      if (kind === 1 || kind === 2) {
        const head = kind === 1 ? GRID : PLAYERS;
        const cells = bytes[at + 1], length = dv.getUint32(at + 2, true);
        const header = bytes.subarray(at + 6, at + 6 + head);
        const p = at + 6 + head;
        events.push({kind, cells, length, header, result: dv.getBigUint64(p, true),
                     fuel: dv.getBigUint64(p + 8, true), hash: dv.getBigUint64(p + 16, true)});
        at = p + 24;
      } else if (kind === 3) {
        events.push({kind, players: bytes.subarray(at + 1, at + 1 + (STATE - PLAYERS))});
        at += 1 + STATE - PLAYERS;
      } else if (kind === 4) {
        const n = dv.getUint32(at + 2, true);
        events.push({kind, cells: bytes[at + 1], grid: bytes.subarray(at + 6, at + 6 + n)});
        at += 6 + n;
      } else if (kind === 6) {
        events.push({kind, bot: bytes[at + 1], state: bytes.subarray(at + 2, at + 2 + STATE_BYTES)});
        at += 2 + STATE_BYTES;
      } else if (kind === 5) {
        events.push({kind, cells: bytes[at + 1], region: bytes[at + 2], chunk: dv.getUint32(at + 3, true),
                     bytes: bytes.subarray(at + 7, at + 71)});
        at += 71;
      } else throw new Error("bad record " + kind + " at " + at);
    }
    return {meta, events};
  }

  function frames(events) {
    // positions of present players per frame, for the map bounds
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const e of events) if (e.kind === 3) {
      const dv = new DataView(e.players.buffer, e.players.byteOffset, e.players.byteLength);
      for (let i = 0; i < 20; i++) {
        if (!dv.getBigUint64(i * 96, true)) continue;
        const x = dv.getFloat64(i * 96 + 16, true), z = dv.getFloat64(i * 96 + 32, true);
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
    }
    return {minX, maxX, minZ, maxZ};
  }

  function start(compiled, trace) {
    const instances = new Map();
    const instance = id => {
      if (!instances.has(id)) instances.set(id, Sh2WasmF64.instantiate(compiled));
      return instances.get(id);
    };
    replay = {compiled, trace, instance, instances, at: 0, steps: 0, seeds: 0, bad: 0, ns: 0, timed: 0,
              fuel: 0n, peak: 0n, state: new Map(), players: null, controls: new Map(),
              frame: 0, bounds: frames(trace.events), done: false, started: performance.now()};
    view.trails.clear();
    view.last = null;
  }

  // run events up to and including the next frame's steps
  function advance() {
    const r = replay, events = r.trace.events, c = r.compiled;
    let sawFrame = false;
    while (r.at < events.length) {
      const e = events[r.at];
      if (e.kind === 3) {
        if (sawFrame) break;
        sawFrame = true;
        r.players = e.players;
        r.frame++;
        r.at++;
        continue;
      }
      r.at++;
      if (e.kind === 6) { r.state.set(e.bot, e.state.slice()); continue; }
      const inst = r.instance(e.cells);
      const mem = inst.memory();
      if (e.kind === 4) { mem.set(e.grid, GRID); continue; }
      if (e.kind === 5) {
        const base = e.region === 1 ? c.outputBase : c.arenaBase;
        const limit = e.region === 1 ? c.outputBase + c.outputCap : c.memoryBytes;
        const from = base + e.chunk * 64, n = Math.max(0, Math.min(64, limit - from));
        mem.set(e.bytes.subarray(0, n), from);
        continue;
      }
      mem.set(e.header, 0);
      let me = -1;
      if (e.kind === 2) {
        mem.set(r.players, PLAYERS);
        me = Number(new DataView(e.header.buffer, e.header.byteOffset).getBigUint64(24, true));
        mem.set(r.state.get(me), STATE);
      }
      const t0 = performance.now();
      const run = inst.runLength(e.length);
      const spent = performance.now() - t0;
      const result = BigInt.asUintN(64, run.result);
      const out = inst.memory().subarray(c.outputBase, c.outputBase + c.outputCap);
      const hash = result <= BigInt(c.outputCap) ? fnv(out.subarray(0, Number(result))) : 0n;
      if (result !== e.result || run.used !== e.fuel || hash !== e.hash) r.bad++;
      r.fuel += run.used;
      if (run.used > r.peak) r.peak = run.used;
      const state = out.slice(STATE_OUT, STATE_OUT + STATE_BYTES);
      if (e.kind === 1) { r.seeds++; continue; }
      r.state.set(me, state);
      r.steps++;
      r.ns += spent * 1e6;
      r.timed++;
      const dv = new DataView(out.buffer, out.byteOffset);
      r.controls.set(me, {yaw: dv.getFloat64(16, true), fire: dv.getBigUint64(32, true) !== 0n,
                          forward: Number(BigInt.asIntN(32, dv.getBigUint64(0, true)))});
    }
    if (r.at >= events.length) r.done = true;
  }

  function draw() {
    const canvas = $("map"), g = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    g.fillStyle = "#0f1418";
    g.fillRect(0, 0, w, h);
    const r = replay;
    if (!r || !r.players) return;
    const b = r.bounds, pad = 6;
    const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, 1) + 2 * pad;
    const scale = Math.min(w, h) / span;
    const ox = (w - (b.maxX - b.minX) * scale) / 2, oz = (h - (b.maxZ - b.minZ) * scale) / 2;
    const px = x => ox + (x - b.minX) * scale, pz = z => h - (oz + (z - b.minZ) * scale);
    g.strokeStyle = "#1c252c";
    g.lineWidth = 1;
    for (let k = Math.ceil(b.minX / 10) * 10; k <= b.maxX; k += 10) { g.beginPath(); g.moveTo(px(k), 0); g.lineTo(px(k), h); g.stroke(); }
    for (let k = Math.ceil(b.minZ / 10) * 10; k <= b.maxZ; k += 10) { g.beginPath(); g.moveTo(0, pz(k)); g.lineTo(w, pz(k)); g.stroke(); }
    const dv = new DataView(r.players.buffer, r.players.byteOffset, r.players.byteLength);
    const newFrame = view.last !== r.frame;
    view.last = r.frame;
    const teams = r.trace.meta.match_mode === 1;
    for (let i = 0; i < 20; i++) {
      if (!dv.getBigUint64(i * 96, true)) continue;
      const health = Number(BigInt.asIntN(64, dv.getBigUint64(i * 96 + 8, true)));
      const x = dv.getFloat64(i * 96 + 16, true), z = dv.getFloat64(i * 96 + 32, true);
      let trail = view.trails.get(i) || [];
      const tail = trail.at(-1);
      if (tail && Math.hypot(x - tail[0], z - tail[1]) > 8) trail = [];      // a respawn, not a walk
      if (newFrame) trail.push([x, z]);
      if (trail.length > 60) trail.shift();
      view.trails.set(i, trail);
      const colour = health <= 0 ? "#555d63" : teams ? ((i & 3) < 2 ? "#e0605a" : "#5a9be0") : `hsl(${i * 37 % 360} 65% 62%)`;
      g.strokeStyle = colour + "55";
      g.lineWidth = 2;
      g.beginPath();
      trail.forEach(([tx, tz], k) => k ? g.lineTo(px(tx), pz(tz)) : g.moveTo(px(tx), pz(tz)));
      g.stroke();
      const c = r.controls.get(i);
      if (c && health > 0) {
        g.strokeStyle = c.fire ? "#ffd166" : colour;
        g.lineWidth = c.fire ? 2.5 : 1.5;
        g.beginPath();
        g.moveTo(px(x), pz(z));
        const reach = c.fire ? 7 : 3.5;
        g.lineTo(px(x + Math.sin(c.yaw) * reach), pz(z + Math.cos(c.yaw) * reach));
        g.stroke();
      }
      g.fillStyle = colour;
      g.beginPath();
      g.arc(px(x), pz(z), Math.max(3, scale * 0.6), 0, 2 * Math.PI);
      g.fill();
    }
  }

  function stats() {
    const r = replay;
    if (!r) return;
    const total = r.trace.meta.steps;
    set("steps", `${r.steps.toLocaleString()} / ${total.toLocaleString()}`);
    set("frame", `${r.frame} (${(r.frame / 30).toFixed(1)} s)`);
    set("bad", r.bad === 0 ? "0" : String(r.bad), r.bad === 0 ? "good" : "bad");
    set("cost", r.timed ? `${(r.ns / r.timed / 1000).toFixed(1)} µs` : "–");
    set("fuel", `${r.peak.toLocaleString()} of ${Number(r.compiled.fuel).toLocaleString()}`);
    if (r.done) {
      const verdict = r.bad === 0 && r.steps === total
        ? `Every step equals the native Windows build: ${r.steps.toLocaleString()} steps and ${r.seeds} seeds, result, fuel and output hash.`
        : `${r.bad} of ${r.steps} steps differ from the native build.`;
      set("verdict", verdict, r.bad === 0 && r.steps === total ? "good" : "bad");
    }
  }

  // The replay runs on a timer, so it keeps going in a background tab; drawing uses animation frames.
  let lastTick = 0;
  function work() {
    const now = performance.now();
    if (replay && playing && !replay.done) {
      if (speed === 0) {
        const until = now + 12;
        while (!replay.done && performance.now() < until) advance();
      } else if (now - lastTick >= TICK_MS / speed) {
        lastTick = now;
        advance();
      }
    }
    setTimeout(work, speed === 0 ? 0 : 4);
  }
  function loop() {
    draw();
    stats();
    requestAnimationFrame(loop);
  }

  async function main() {
    try {
      set("status", "Loading the Mosaic source and the match…");
      const [source, traceGz] = await Promise.all([
        fetch("arena-bot-brain.hlir").then(r => r.ok ? r.text() : Promise.reject(new Error("source " + r.status))),
        fetch("match.trace.gz").then(r => r.ok ? r.arrayBuffer() : Promise.reject(new Error("trace " + r.status)))]);
      const trace = parse(await gunzip(traceGz));
      const t0 = performance.now();
      const compiled = Sh2WasmF64.compile(source);
      compiled.module = await WebAssembly.compile(compiled.bytes);
      const ms = performance.now() - t0;
      const sha = hex(await crypto.subtle.digest("SHA-256", compiled.bytes));
      const same = sha === trace.meta.wasm_sha256;
      set("compile", `${source.split("\n").length.toLocaleString()} lines of Mosaic → ${compiled.bytes.length.toLocaleString()} bytes of WASM in ${ms.toFixed(0)} ms`);
      set("sha", same ? `${sha.slice(0, 16)}… equals the build's` : `${sha.slice(0, 16)}… differs from the build's ${trace.meta.wasm_sha256.slice(0, 16)}…`, same ? "good" : "bad");
      const m = trace.meta;
      set("match", `Map ${m.map}, ${m.match_mode === 1 ? "teams" : "free-for-all"}, ${m.players} bots, ${["Normal", "Easy", "Hard"][m.skill]}, seed ${m.seed}, ${m.seconds} s`);
      set("status", "Replaying the native match through the WASM brain.");
      start(compiled, trace);
      requestAnimationFrame(loop);
      work();
    } catch (error) {
      set("status", "Could not start: " + error.message, "bad");
    }
  }

  $("play").onclick = () => { playing = !playing; $("play").textContent = playing ? "Pause" : "Play"; };
  $("restart").onclick = () => { if (replay) { start(replay.compiled, replay.trace); set("verdict", ""); } };
  document.querySelectorAll("[data-speed]").forEach(button => button.onclick = () => {
    speed = Number(button.dataset.speed);
    document.querySelectorAll("[data-speed]").forEach(b => b.classList.toggle("on", b === button));
  });
  window.chadsBrain = () => replay && {steps: replay.steps, seeds: replay.seeds, bad: replay.bad, done: replay.done,
    total: replay.trace.meta.steps, us: replay.timed ? replay.ns / replay.timed / 1000 : null,
    peak: Number(replay.peak), sha: $("sha").textContent};
  main();
})();
