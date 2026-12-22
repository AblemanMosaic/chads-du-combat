// The browser side of the determinism proof, shared by the proof page and Node: run the seeded
// Bot Battle on the live engine (the game's own engine.js and shipped modules) and compare every
// tick's whole-state hash (command 78) and bots hash (81) with the native Mosaic module's.
import { MatchEngine } from "../engine/engine.js";

export function parseTiles(buffer) {
  const v = new DataView(buffer);
  const h = v.getUint32(0, true), c = v.getUint32(4, true);
  return { head: new Uint8Array(buffer, 8, h).slice(), cells: new Uint8Array(buffer, 8 + h, c).slice() };
}

export function* proveMap(matchModule, matchMeta, record, tiles, ref, cfg) {
  const engine = new MatchEngine(matchModule, matchMeta);
  engine.setup({ map: ref.map, mode: cfg.mode, enemies: cfg.enemies, seed: cfg.seed, skill: cfg.skill,
                 bots: cfg.bots, watch: cfg.watch }, record, tiles);
  let differ = 0, firstDiff = -1, botsDiffer = 0;
  const t0 = performance.now();
  for (let t = 0; t < cfg.ticks; ++t) {
    engine.step(null, -1);
    const h = engine.hash.toString(16).padStart(16, "0"), b = engine.botsHash.toString(16).padStart(16, "0");
    if (h !== ref.hash.substr(16 * t, 16)) { ++differ; if (firstDiff < 0) firstDiff = t; }
    if (b !== ref.bots_hash.substr(16 * t, 16)) { ++botsDiffer; if (firstDiff < 0) firstDiff = t; }
    if (t % 60 === 59) yield { tick: t + 1, differ, botsDiffer };
  }
  const ms = (performance.now() - t0) / cfg.ticks;
  return { ticks: cfg.ticks, state_hash_differences: differ, bots_hash_differences: botsDiffer, first_difference_tick: firstDiff,
           stream: engine.stream.hex(), native_stream: ref.stream, stream_equal: engine.stream.hex() === ref.stream,
           final_hash: engine.hash.toString(16).padStart(16, "0"), ms_per_tick: +ms.toFixed(3) };
}
